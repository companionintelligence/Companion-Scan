"""Compare focused detection with and without one-frame feature reuse.

Prepare views with rehearse_hdri.py --scene workshop --prepare-only. With
both pinned models already installed, run the worker's Python interpreter:

  python scripts/benchmark_workshop.py out/workshop --device mps --rounds 2

Optionally add --previous old/workshop/focus.json to rerun the former
preset on the same images. The preset condition uses the shelf crop.
The cached and uncached conditions use the same full-frame power saw query
to exercise feature reuse. All conditions use the current worker. Timings
exclude model loads, disk IO, scoring and one warm-up per condition. Output is JSON on stdout.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import statistics
import time

from grounded_sam2_worker import (
    KeyframeDetector, MAX_INSTANCES, REVISIONS, _detect_boxes, checkpoints, detect_boxes,
    read_frame, segment_boxes,
)
from score_hdri_rehearsals import FIXTURE, THRESHOLD, match, verified_views


def conditions(scene, views, previous):
    prompts = {}
    labels = scene['prompt'].split(', ')
    if previous is not None:
        old = json.loads(previous.read_text())
        expected = dict(schemaVersion=1, sessionId='workshop', engine='grounded-sam2',
                        models=REVISIONS, threshold=THRESHOLD, maxInstancesPerFrame=MAX_INSTANCES,
                        labels='work glove, saw, shelf, fluorescent light, bag, screwdriver, cable, '
                               'workbench, hammer, drill, wrench, vise'.split(', '), focusLabels=['saw'])
        if old.get('focusLabels') == ['power saw'] and 'power saw' in labels:
            expected.update(labels=labels, focusLabels=['power saw'])
        if (any(old.get(k) != v for k, v in expected.items()) or
                [(f['file'], f['sha256']) for f in old['frames']] != [(v['file'], v['sha256']) for v in views]):
            raise ValueError('Previous Workshop preset, model or photo mismatch')
        prompts['previousUncached'] = (old['labels'], old['focusLabels'])
    # The crop is a different image. It cannot reuse the broad encoder.
    # Keep an explicit full-frame pair to detect cache regressions.
    if scene['focus'] == ['shelving unit'] and 'power saw' in labels:
        prompts['preset'] = (labels, scene['focus'])
        prompts['uncached'] = prompts['cached'] = (labels, ['power saw'])
    else:
        prompts['uncached'] = prompts['cached'] = (labels, scene['focus'])
    return prompts


def benchmark(folder, views, prompts, rounds, run):
    rows = []
    # Both paths decode the same bytes. Reverse the order on alternate frames
    # and rounds to avoid systematically favoring the second call.
    for step in range(-1, rounds):
        for i, view in enumerate(views[:1] if step < 0 else views):
            raw = read_frame(folder / view['file'])
            if hashlib.sha256(raw).hexdigest() != view['sha256']:
                raise ValueError('Photo changed during benchmark')
            names = list(prompts)
            if step >= 0 and (i + step) % 2:
                names.reverse()
            results = {}
            for name in names:
                items, detection_ms, total_ms = run(raw, *prompts[name], name in ('cached', 'preset'))
                results[name] = items
                if step >= 0:
                    rows.append(dict(condition=name, case=view['case'], round=step + 1, sha256=view['sha256'],
                                     hits=match(view['points'], items), masks=len(items),
                                     detectorMs=detection_ms, elapsedMs=total_ms))
            if results['cached'] != results['uncached']:
                raise ValueError(f"{view['case']}: cached masks or metadata changed")
    medians = {name: {k: statistics.median(r[k] for r in rows if r['condition'] == name)
                      for k in ('detectorMs', 'elapsedMs')} for name in prompts}
    return dict(identical=True, prompts=prompts, rounds=rounds, medians=medians, samples=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--previous', type=Path)
    parser.add_argument('--device', choices=('auto', 'mps', 'cpu', 'cuda', 'xpu'), default='auto')
    parser.add_argument('--rounds', type=int, default=2, choices=range(1, 11))
    args = parser.parse_args()
    scene = json.loads(FIXTURE.read_text())['workshop']
    views = verified_views(args.folder, 'workshop', scene)
    prompts = conditions(scene, views, args.previous)

    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'
    os.environ.setdefault('PYTORCH_ENABLE_MPS_FALLBACK', '1')
    from transformers import Sam2Model, Sam2Processor
    dino, sam = checkpoints()
    detector = KeyframeDetector(dino, args.device, whole_phrases=True)
    processor = Sam2Processor.from_pretrained(sam, local_files_only=True)
    model = Sam2Model.from_pretrained(sam, local_files_only=True).to(detector.device).eval()

    def run(raw, labels, focus, cached):
        detect = detect_boxes if cached else _detect_boxes
        start = time.perf_counter()
        boxes = detect(raw, labels, THRESHOLD, detector, focus)
        detected = time.perf_counter()
        _, _, items = segment_boxes(raw, boxes, processor, model, detector.device)
        end = time.perf_counter()
        return items, round((detected - start) * 1000), round((end - start) * 1000)

    result = benchmark(args.folder, views, prompts, args.rounds, run)
    result.update(device=detector.device_label, models=REVISIONS, threshold=THRESHOLD)
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
