# Automatic focus on 15 panoramas

[Fixture](field-focus.json) · [Focus tests](../../tests/unit/python/test_scan_tag_models.py) · [Worker](../../scripts/grounded_sam2_worker.py)

To check the [authenticated queue](../../tests/unit/server/grounded_sam2.test.ts) after projection, set `SCAN_FIELD_TEST_FRAMES` to the directory containing the eight Forest Slope frames. Point `GROUNDED_SAM2_PYTHON` to an environment with Grounded SAM 2 and [BioCLIP 2](../pipelines/scan-tags.md) staged. Run `node --test --test-name-pattern='forest preset' tests/unit/server/grounded_sam2.test.ts`.

| Paired run | Observation hits | Points hit at least once | Hit twice | Masks | Median ms/view |
| --- | ---: | ---: | ---: | ---: | ---: |
| Wide | 89/150 | 51/75 | 38/75 | 806 | 776.5 |
| Wide plus focus | 109/150 | 61/75 | 48/75 | 1,059 | 2,902.5 |

The first six reused [prior references](poly-haven-field.json) and improved from 36 to 44 of 60 hits. The nine additional scenes improved from 53 to 65 of 90. Their 45 points were chosen before inspecting detections. Tree trunk checks rose from 18/42 to 36/42. Rock and saw checks each gained one match. No marked hits were lost. These selected pixels cannot establish general accuracy, outline quality, unique counts or 3D positions. All eight headings share one camera center. Apple M2 Max MPS FP32 timings include the first frame and exclude model load. Concurrent workloads limit speed comparisons.

## Reproduce

Use a clean scratch directory with the fixture at its repository-relative path and your matching 4096 × 2048 panoramas in `exr/`. Only names, hashes, prompts and annotations are included. This projection used OpenEXR 3.5.5, NumPy 2.2.6, OpenCV 4.12.0 and Pillow 13.0.0. Each JPEG spans 90° horizontally at zero pitch. Verify hashes before comparing scores.

```python
import cv2, hashlib, json, math, numpy as np, OpenEXR
from pathlib import Path
from PIL import Image

d = json.loads(Path('docs/testing/field-focus.json').read_text())
x = (np.arange(960, dtype='float32') + .5 - 480)[None, :] / 480
y = (360 - np.arange(720, dtype='float32') - .5)[:, None] / 480
alt = np.arctan2(y, np.hypot(x, np.ones_like(y)))
for name, s in d['scenes'].items():
    src = Path('exr') / s['file']
    assert hashlib.sha256(src.read_bytes()).hexdigest() == s['sha256']
    channels = OpenEXR.File(str(src)).channels()
    rgb = channels['RGBA' if 'RGBA' in channels else 'RGB'].pixels[:, :, :3].astype('float32')
    np.nan_to_num(rgb, copy=False, posinf=65000, neginf=0)
    np.clip(rgb, 0, 65000, out=rgb)
    lum = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    a = lum * (.19 / max(float(np.median(lum[::4, ::4])), 1e-5))
    b = a * (2.51*a + .03) / (a * (2.43*a + .59) + .14)
    rgb *= (.86 * b / (lum + 1e-8))[:, :, None]
    rgb = np.clip(rgb + .14 * b[:, :, None], 0, 1)
    pano = (np.where(rgb < .0031308, 12.92*rgb, 1.055*rgb**(1/2.4)-.055)*255+.5).astype('uint8')
    out = Path('frames') / name
    out.mkdir(parents=True, exist_ok=True)
    for i, yaw in enumerate(d['yawDeg']):
        lon = np.arctan2(x, np.ones_like(y)) + math.radians(yaw)
        u, v = (.5 + lon / (2*math.pi))*4096-.5, (.5 - alt / math.pi)*2048-.5
        view = cv2.remap(pano, u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
        f = out / f'kf-{i:05d}.jpg'
        Image.fromarray(view).save(f, quality=95, subsampling=0)
        assert hashlib.sha256(f.read_bytes()).hexdigest() == s['views'][i][0]
```

Run this loop once from the repository root with `d` loaded as above, `frames` set to the absolute scratch frames directory as a `Path`, and both pinned models cached in the worker environment.

```python
import subprocess, sys
for name, s in d['scenes'].items():
    args = [sys.executable, 'scripts/grounded_sam2_worker.py', '--engine', 'grounded-sam2',
            '--session-dir', str(frames / name), '--prompt', s['wide'], '--threshold', '0.30', '--raw-masks']
    for i in range(8):
        args.extend(['--frame', f'kf-{i:05d}.jpg'])
    for phase, labels in [('wide', []), ('focused', s['focus'])]:
        output = frames.parent / f'{name}-{phase}.json'
        subprocess.run([*args, *('--focus='+x for x in labels), '--out', str(output)], check=True)
```

Each `views` entry is `[JPEG SHA-256, [[point index, x, y], …]]` in `yawDeg` order. Use zero-based indices into `pointsLabelXY` and pixels from the upper left. For each frame, maximize one-to-one matches between annotations and unflagged masks covering that pixel. Break ties by total detector score. Require exact labels, allowing TV or computer monitor for monitor and handbag for bag. The workshop's fluorescent light therefore misses the light check. Count all proposals in Masks. Pool the 120 frame `elapsedMs` values per phase for the median.
