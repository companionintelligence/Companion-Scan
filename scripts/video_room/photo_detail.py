"""Match the light in overlapping camera views without changing the scene geometry."""
import cv2
import numpy as np


def exposure_gains(probes, visible):
    """Fit a small exposure offset per camera using the same visible surface
    patches. The graph has no edge between cameras without reliable overlap.
    A weak unit-gain prior leaves isolated views and poorly linked groups alone.
    """
    count = len(visible)
    normal = np.eye(count, dtype=float)*.08
    rhs = np.zeros(count)
    colors = probes.reshape(count, visible.shape[1], -1, 3).astype(np.float32)
    light = colors @ np.array([.114, .587, .299], np.float32)
    useful = ((light > 30) & (light < 218) & (colors.max(-1) < 246)).all(-1)
    valid = useful & visible
    log_light = np.log(np.maximum(light, 1)).mean(-1)
    for i in range(count):
        for j in range(i):
            overlap = valid[i] & valid[j]
            if overlap.sum() < 24:
                continue
            # A bounded spread of corresponding faces keeps large jobs predictable.
            ids = np.flatnonzero(overlap)
            ids = ids[::max(1, (len(ids)+1023)//1024)]
            delta = log_light[j, ids] - log_light[i, ids]
            offset = np.median(delta)
            if abs(offset) > .5 or np.mean(np.abs(delta - offset) < .1) < .65:
                continue
            weight = min(1, len(ids)/120)
            normal[i, i] += weight
            normal[j, j] += weight
            normal[i, j] -= weight
            normal[j, i] -= weight
            rhs[i] += offset*weight
            rhs[j] -= offset*weight
    return np.exp(np.clip(np.linalg.solve(normal, rhs), -.22, .22))


def balance_views(textures, samples, scores):
    gains = exposure_gains(samples, scores > 0)
    adjusted = 0
    for i, gain in enumerate(gains):
        if abs(gain - 1) < .01:
            continue
        view, image, depth, res = textures[i]
        # Keep specular highlights from clipping when lifting a dimmer view.
        ramp = np.arange(256, dtype=float)
        curve = ramp*gain
        if gain > 1:
            start = 188
            curve[start:] = np.linspace(curve[start], 255, 256-start)
        lut = np.rint(curve).astype(np.uint8)
        textures[i] = (view, cv2.LUT(image, lut), depth, res)
        samples[i] = lut[samples[i].astype(np.uint8)]
        adjusted += 1
    return adjusted


def local_detail(image, coords):
    """A small bounded preference for detail at this patch, not a global
    penalty against an otherwise sharp frame with a blank wall in it."""
    grey = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    detail = cv2.absdiff(grey, cv2.GaussianBlur(grey, (5, 5), 1.2))
    detail = cv2.blur(detail, (7, 7))
    x, y = np.rint(coords).astype(int).T
    contrast = detail[y, x].reshape(-1, 4).mean(-1)
    return .75 + .65 * contrast/(contrast+3)


# Convert only the two corroborating samples. Blending in sRGB would darken
# the transition between views along high contrast trim and edges.
_linear = np.arange(256, dtype=np.float32)/255
_linear = np.where(_linear <= .04045, _linear/12.92, ((_linear+.055)/1.055)**2.4)
_x = np.arange(4096, dtype=np.float32)/4095
_srgb = np.rint(255*np.where(_x <= .0031308, 12.92*_x, 1.055*_x**(1/2.4)-.055)).astype(np.uint8)


def blend_supported(colors, trusted, report):
    """Only blend similar observations. Prefer the strongest sharp view at
    edges. A fourth or later camera can recover an otherwise occluded texel."""
    rgb = np.zeros((colors.shape[1], 3), np.uint8)
    covered = np.zeros(len(rgb), bool)
    for i in range(len(colors)-1):
        ids = np.flatnonzero(trusted[i] & ~covered)
        if not len(ids):
            continue
        a = colors[i, ids]
        others = colors[i+1:, ids]
        gap = np.max(np.abs(a - others), axis=2)
        gap[~trusted[i+1:, ids]] = 1000
        choice = np.argmin(gap, axis=0)
        delta = gap[choice, np.arange(len(ids))]
        agree = delta <= 50
        if not np.any(agree):
            continue
        keep = ids[agree]
        b = others[choice[agree], np.flatnonzero(agree)]
        # Fade the secondary view out before it can double an edge.
        mix = (np.clip((32 - delta[agree])/24, 0, 1)*.42)[:, None]
        light = _linear[a[agree]]*(1-mix) + _linear[b]*mix
        rgb[keep] = _srgb[np.rint(light*4095).astype(np.int32)]
        covered[keep] = True
    report['corroborated_texels'] += int(covered.sum())
    report['unconfirmed_texels'] += int((~covered).sum())
    return rgb, covered
