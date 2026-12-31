"""Bounded, in-memory reader for unmeasured Scan video proposals only."""
from dataclasses import dataclass
import json
from pathlib import Path
import struct

import cv2
import numpy as np

from .scene import MAX_NODES, MAX_TEXTURE, MAX_TRIANGLES, _glb


MAX_BYTES = 18 * 1024 * 1024


def _check(ok):
    if not ok:
        raise ValueError('Expected a Scan video proposal with its original framing.')


def _vec(values):
    _check(isinstance(values, list) and len(values) == 3 and
           all(type(x) in (int, float) and abs(x) <= 10000 for x in values))
    return np.array(values, dtype=float)


def _atlas(png):
    # Never send an unchecked image or metadata to the codec.
    _check(57 <= len(png) <= 14 * 1024 * 1024 and
           png[:16] == b'\x89PNG\r\n\x1a\n\0\0\0\rIHDR' and png[24:29] == b'\x08\x02\0\0\0')
    w, h = struct.unpack_from('>II', png, 16)
    _check(0 < w <= MAX_TEXTURE and 0 < h <= MAX_TEXTURE)
    offset = 33
    while offset+12 <= len(png) and png[offset+4:offset+8] == b'IDAT':
        offset += 12+struct.unpack_from('>I', png, offset)[0]
    _check(33 < offset == len(png)-12 and png[offset:offset+8] == b'\0\0\0\0IEND')
    result = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
    _check(result is not None and result.shape == (h, w, 3))
    return result


@dataclass
class Proposal:
    parts: list
    atlas: np.ndarray
    eye: np.ndarray
    target: np.ndarray
    up: np.ndarray
    fov: float
    aspect: float

    def transformed(self, matrix):
        # Rebuild from geometry and RGB alone. Drop the entire original JSON,
        # re-centre local node pivots, and retain the moving visit's camera.
        linear, shift = matrix[:3, :3], matrix[:3, 3]
        up = linear @ self.up
        view = dict(eye=(linear @ self.eye+shift).tolist(),
                    target=(linear @ self.target+shift).tolist(),
                    up=(up/np.linalg.norm(up)).tolist(), fov=self.fov, aspect=self.aspect)
        parts = [(kind, pos @ linear.T + shift, uv) for kind, pos, uv in self.parts]
        data = _glb(parts, self.atlas, view)
        decode(data)  # check editor bounds again after scaling
        return data


def read(path: Path):
    _check(not path.is_symlink() and path.is_file() and path.stat().st_size <= MAX_BYTES)
    with path.open('rb') as stream:
        return stream.read(MAX_BYTES+1)


def decode(raw: bytes) -> Proposal:
    """No external buffers, image URIs, arbitrary graph traversal, plugins or filenames."""
    try:
        return _decode(raw)
    except (KeyError, IndexError, TypeError, ValueError, OverflowError, RecursionError,
            struct.error, cv2.error) as exc:
        raise ValueError('Invalid or unsupported Scan video proposal.') from exc


def _decode(raw):
    _check(32 <= len(raw) <= MAX_BYTES and len(raw) % 4 == 0)
    magic, version, size, n, tag = struct.unpack_from('<4sIII4s', raw)
    _check((magic, version, size, tag) == (b'glTF', 2, len(raw), b'JSON') and
           n % 4 == 0 and n <= 512*1024 and 28+n < size)
    data = memoryview(raw)[28+n:]
    _check(struct.unpack_from('<I4s', raw, 20+n) == (len(data), b'BIN\0'))
    doc = json.loads(raw[20:20+n].decode('utf-8'))
    nodes = doc['nodes']
    count = len(nodes)
    _check(isinstance(nodes, list) and 1 <= count <= MAX_NODES)
    scene, = doc['scenes']
    view = scene['extras']['view']
    eye, up, target = (_vec(view[k]) for k in ('eye', 'up', 'target'))
    fov, aspect = view['fov'], view['aspect']
    forward = target-eye
    _check(set(view) == {'eye', 'up', 'target', 'fov', 'aspect'} and
           type(fov) in (float, int) and 1 <= fov <= 175 and
           type(aspect) in (float, int) and .05 <= aspect <= 20 and
           np.linalg.norm(forward) > 1e-6 and abs(np.linalg.norm(up)-1) < .001 and
           abs(forward @ up) < .001*np.linalg.norm(forward))
    _check(scene == dict(nodes=list(range(count)), extras=dict(
        schema='companion.video-room.v1', measured=False, view=view)) and
        scene['extras']['measured'] is False)
    views, acc, meshes = doc['bufferViews'], doc['accessors'], doc['meshes']
    _check(len(views) == 2*count+1 and len(acc) == count*2 and len(meshes) == count)
    _check(doc == dict(
        asset=dict(generator='Companion Scan', version='2.0'), scene=0, scenes=[scene],
        nodes=nodes, meshes=meshes, accessors=acc, bufferViews=views,
        buffers=[dict(byteLength=len(data))], images=[dict(bufferView=2*count, mimeType='image/png')],
        extensionsUsed=['KHR_materials_unlit'], textures=[dict(sampler=0, source=0)],
        samplers=[dict(magFilter=9729, minFilter=9729, wrapS=33071, wrapT=33071)],
        materials=[dict(doubleSided=True, extensions={'KHR_materials_unlit': {}},
                        pbrMetallicRoughness=dict(baseColorTexture=dict(index=0),
                                                  metallicFactor=0, roughnessFactor=1))]))
    cursor = total = 0

    def attribute(index, length, width):
        nonlocal cursor
        size = 4*width*length
        _check(views[index] == dict(buffer=0, byteOffset=cursor, byteLength=size, target=34962))
        attr = dict(bufferView=index, byteOffset=0, componentType=5126, count=length,
                    type='VEC'+str(width))
        values = np.frombuffer(data, '<f4', count=length*width, offset=cursor).reshape(-1, 3, width)
        cursor += size
        if width == 3:
            low, high = _vec(acc[index]['min']), _vec(acc[index]['max'])
            _check((np.abs(values) <= 10000).all() and (values >= low-1e-5).all()
                   and (values <= high+1e-5).all())
            attr.update(min=low.tolist(), max=high.tolist())
        else:
            _check((values >= 0).all() and (values <= 1).all())
        _check(acc[index] == attr)
        return values

    parts, counts = [], dict(surface=0, component=0)
    for i, node in enumerate(nodes):
        kind = node['extras']['kind']
        counts[kind] += 1
        pivot = _vec(node['translation'])
        _check(node == dict(name=f'{kind.title()} {counts[kind]}', translation=pivot.tolist(), mesh=i,
                            extras=dict(kind=kind, editable=kind == 'component',
                                        id=f'{kind}-{counts[kind]}')))
        _check(meshes[i] == dict(primitives=[dict(attributes=dict(POSITION=2*i, TEXCOORD_0=2*i+1),
                                                  mode=4, material=0)]))
        length = acc[2*i]['count']
        _check(type(length) is int and length > 0 and length % 3 == 0)
        total += length
        _check(total <= 3*MAX_TRIANGLES)
        xyz = attribute(2*i, length, 3) + pivot
        parts.append((kind, xyz, attribute(2*i+1, length, 2)))
    length = views[-1]['byteLength']
    _check(type(length) is int and length > 0 and
           views[-1] == dict(buffer=0, byteOffset=cursor, byteLength=length) and
           0 <= len(data)-cursor-length < 4 and not any(data[cursor+length:]))
    return Proposal(parts, _atlas(data[cursor:cursor+length]), eye, target, up, fov, aspect)
