"""Opt-in post-hoc sensitivity check. Print both scores without modifying inputs.

python tests/support/audit_field_annotations.py PREPARED_DECK BEFORE AFTER > review.json

Use the same folders as compare_field_recovery.py. The original score remains
authoritative. The candidate changes a whole panorama ray or all timestamps,
never individual misses. Require the reviewed JPEGs and one-based mark IDs.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
import hashlib
import json
from pathlib import Path

from compare_field_recovery import DECK, changes, checked_views, compare, require, score_mode, summarize

REVIEW = DECK.with_name('field-annotation-review.json')


def amend(scene, group):
    """Change only the listed mark, before projecting any panorama rays."""
    require(scene['sha256'] == group['sourceSha256'], 'Source revision changed')
    candidate = deepcopy(scene)
    anchors = candidate['timepoints'] if 'timepoints' in candidate else [candidate['reference']]
    i = group['mark'] - 1
    for marks in anchors:
        require(0 <= i < len(marks) and marks[i] == group['original'], 'Reviewed anchor changed')
        replacement = group['candidate']
        require(replacement[0] in scene['prompt'].split(', ') and replacement not in marks,
                'Unknown or duplicate candidate')
        marks[i] = replacement
    return candidate


def keyed(rows):
    result = {(r['scene'], r['view'], r['mark']): r for r in rows}
    require(len(result) == len(rows), 'Duplicate point identity')
    return result


def audit(folder, before, after):
    review = json.loads(REVIEW.read_text())
    data = DECK.read_bytes()
    require(hashlib.sha256(data).hexdigest() == review['deckSha256'], 'Primary deck changed')
    deck = json.loads(data)
    groups = review['groups']
    require(len(groups) == 2 and len({g['scene'] for g in groups}) == 2, 'Missing or duplicate group')
    original, rows = compare(folder, before, after)
    baseline = keyed(rows)
    require(len(baseline) == 600, 'Unexpected field deck size')
    candidate = baseline.copy()
    edits = []
    for group in groups:
        name = group['scene']
        scene = amend(deck[name], group)
        views = checked_views(folder / name, scene)
        for stage, run in [('before', before), ('after', after)]:
            score_mode(views, scene, 'focus', run / name / 'focus.json')
            for view in views:
                view[stage] = view.pop('focus')
                require(view[stage]['device'] == original['device'], 'Inference backend changed')
        revised = keyed(list(changes(name, scene, views)))
        require(revised.keys() == {k for k in baseline if k[0] == name}, 'Candidate dropped or added points')
        seen = {}
        for key, row in revised.items():
            previous = baseline[key]
            if row['mark'] != group['mark']:
                require(row == previous, 'An unrelated point changed')
                continue
            require(previous['sha256'] == row['sha256'], 'Input frame changed')
            seen[row['view']] = row['sha256']
            edits.append(dict(original=previous, candidate=row))
            candidate[key] = row
        require(seen == group['views'], 'Missing view or unreviewed JPEG')
    require(len(edits) == 9, 'Incomplete annotation review')
    trial = dict(device=original['device'], frames=original['frames'], **summarize(list(candidate.values())))
    return dict(status='Post-hoc annotation trial. Original scores remain authoritative.',
                original=original, candidate=trial, edits=edits,
                remainingMisses=[r for r in candidate.values() if not r['after']])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('deck', 'before', 'after'):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    print(json.dumps(audit(args.deck, args.before, args.after), indent=2))
