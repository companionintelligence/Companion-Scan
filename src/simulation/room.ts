import type { SimulatorRoom } from './studio';

// Local, opt-in geometry only. Never resolve URLs from imported files.
// Little-endian packed arrays match the environments prepared by Scan.
function bytes(input: string) {
  const text = atob(input);
  const data = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) data[i] = text.charCodeAt(i);
  return data.buffer;
}

function tuple(input: unknown, count: number): input is number[] {
  return Array.isArray(input) && input.length === count &&
    input.every(v => Number.isFinite(v) && Math.abs(v) < 200);
}

export async function readRoom(file: File) {
  if (file.size > 16 * 1024 * 1024) throw new Error('Room exceeds 16 MB');
  const room: SimulatorRoom = JSON.parse(await file.text());
  if (room.format !== 'companion-room/1' || !['quest', 'pico'].includes(room.room) ||
      !/^[a-f0-9]{64}$/.test(room.sourceSha256) ||
      room.name !== room.room + '_' + room.sourceSha256.slice(0,12) ||
      typeof room.title !== 'string' || !/^[\w -]{1,42}$/.test(room.title) ||
      !Number.isFinite(room.yaw) || Math.abs(room.yaw) > 360 ||
      !(Number.isFinite(room.reachM) && room.reachM > 0 && room.reachM <= 1) ||
      !tuple(room.cameraOrigin, 3) || room.origin.lat !== 1 || room.origin.lon !== 1 || room.origin.altitude !== 10 ||
      !Array.isArray(room.objects) || room.objects.length > 128) throw new Error('Invalid room');
  const ids = new Set<string>();
  for (const o of room.objects) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(o.objectId) ||
        o.id !== 'sim-' + room.room + '-' + o.objectId || ids.has(o.id) ||
        typeof o.anchor !== 'string' || !/^[\w.-]{1,128}$/.test(o.anchor) ||
        typeof o.label !== 'string' || !/^[\w -]{1,64}$/.test(o.label) ||
        !tuple(o.position,3) || !tuple(o.size,3) || !tuple(o.quaternion,4) ||
        Math.abs(Math.hypot(...o.quaternion)-1) > .001 || o.size[0] <= 0 || o.size[1] <= 0 || o.size[2] < 0 ||
        o.placement !== (o.size[2] === 0 ? 'scene-plane' : 'scene-volume')) throw new Error('Invalid room anchor');
    ids.add(o.id);
  }
  const grid = {
    positions: new Float32Array(bytes(room.positions)),
    indices: new Uint32Array(bytes(room.indices)),
    uv: new Float32Array(bytes(room.uv)),
  };
  const count = grid.positions.length / 3;
  if (!Number.isInteger(count) || count < 3 || count > 250000 || grid.uv.length !== count * 2 ||
      !grid.indices.length || grid.indices.length % 3 || grid.indices.length > 1200000 ||
      grid.indices.some(i => i >= count) || !grid.uv.every(Number.isFinite) ||
      !grid.positions.every(n => Number.isFinite(n) && Math.abs(n) < 200)) throw new Error('Invalid room mesh');
  const texture = bytes(room.texture);
  // Accept only the WebP atlas the packer produces. Check dimensions before decoding.
  const header = new DataView(texture);
  if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57454250) throw new Error('Expected WebP');
  const codec = header.getUint32(12);
  if (codec === 0x5650384c && header.getUint8(20) === 47) {
    const size = header.getUint32(21,true);
    if ((size & 16383) !== 15 || ((size >>> 14) & 16383) >= 12288) throw new Error('Invalid panel atlas');
  } else if (codec !== 0x56503820 || header.getUint16(26,true) !== 3072 || header.getUint16(28,true) !== 1536) {
    throw new Error('Invalid apartment atlas');
  }
  const image = new Image();
  const url = URL.createObjectURL(new Blob([texture], {type: 'image/webp'}));
  try {
    image.src = url;
    await image.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  return { room, grid, image };
}
