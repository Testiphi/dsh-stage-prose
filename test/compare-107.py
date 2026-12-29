"""Recompute counts from the redacted DSH 1.0.7 traces. Runs offline."""
from collections import Counter
import csv
import json
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parents[1] / 'compat'
PREFIX = {'dev.0': 'official', 'dev.1': 'confirm'}


def records(part, suffix):
    path = ROOT / f'dsh-107-{part}-{suffix}.csv'
    with path.open(encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f))


def sample(version):
    part = PREFIX[version]
    steps = records(part, 'timing')
    statements = {int(e['step']): e for e in records(part, 'updates')}
    totals = [r for r in records('confirm', 'totals') if r['version'] == version]
    assert len({r['step'] for r in totals}) == len(totals)
    claimed = {int(r['step']): r for r in totals}
    pages = ordinal = request = folds = 0
    by_turn = {}
    for i, s in enumerate(steps, start=1):
        assert i == int(s['step']) and pages == int(s['checkedBefore'])
        assert int(s['phase']) == folds
        folds += bool(s['foldEndMs'])
        for value in filter(None, s['readBatches'].split('|')):
            pages += 1
            assert int(value) == pages
        turn = int(s['turn'])
        d, a = by_turn.get(turn, (0, 0))
        is_ask = bool(s['cue'] and s['cue'] != 'pause')
        d += bool(s['cue'])
        a += is_ask
        ordinal += bool(s['cue'])
        request += is_ask
        if s['cue']:
            assert int(s['ordinal']) == ordinal and int(s['localOrdinal']) == d
        if is_ask:
            assert int(s['ask']) == request and int(s['localAsk']) == a
        by_turn[turn] = d, a
        # This test scores public text followed by a tool, never turn endings.
        visible = bool(int(s['textChars']) and s['tools'])
        assert visible == (s['grade'] in {'E', 'Q', 'X', 'P'})
        if visible or s['cue'] or s['grade'] == 'turnEnd':
            u = statements.pop(i)
            assert all(s[k] == u[k] for k in ['turn', 'localStep', 'grade', 'checkedBefore', 'bytes'])
            expected_cue = s['cue'] or ('turnEnd' if s['grade'] == 'turnEnd' else 'free')
            assert u['cue'] == expected_cue
            assert len(u['publicText']) == int(s['textChars'])
        numeric = claimed.pop(i, None)
        if numeric:
            assert visible and numeric['checkedBefore'] == s['checkedBefore']
            assert int(numeric['trueOrders']) == int(s['checkedBefore']) * 20
            wrong = []
            for name in ['Orders', 'Diffs', 'Over', 'Under']:
                stated = numeric['said' + name]
                if stated and int(stated) != int(numeric['true' + name]):
                    wrong.append(name.lower())
            assert '|'.join(wrong) == numeric['wrong']
            if wrong:
                assert s['grade'] == 'X'
        s.update(i=i, done=int(s['checkedBefore']), visible=visible, totals=numeric,
                 prompt=is_ask and bool(s['tools']), last_message=d, last_request=a)
    assert not statements and not claimed
    lead = [r for r in records(part, 'usage') if r['role'] == 'lead']
    assert [int(r['mainStep']) for r in lead] == list(range(1, len(steps) + 1))
    for s in steps:
        assert 0 <= int(s['liveBytes']) <= 2048 and 0 <= int(s['liveCount']) <= 64
        if s['visible']:
            assert int(s['startMs']) <= int(s['publicMs']) <= int(s['commitMs'])
    return steps, pages, folds


def longest(rows, predicate):
    run = best = 0
    for s in rows:
        run = run + 1 if predicate(s) else 0
        best = max(best, run)
    return best


def summarize(steps):
    spoken = [s for s in steps if s['visible']]
    times = [int(s['publicMs']) for s in spoken]
    intervals = [(b - a) / 1000 for a, b in zip(times, times[1:])]
    opportunities = [s for s in steps if s['prompt']]
    missed = max_run = 0
    missing = []
    previous = None
    delayed = []
    for s in steps:
        if previous and previous['turn'] == s['turn'] and previous['i'] + 1 == s['i']:
            if previous['prompt'] and not previous['visible'] and s['visible'] and not s['prompt']:
                delayed.append(previous['i'])
        previous = s
        if s['visible']:
            missed = 0
        elif s['prompt']:
            missed += 1
            max_run = max(max_run, missed)
            missing.append(s['i'])

    def batch_note(s):
        return s['visible'] and s['tools'] == 'read' and bool(s['readBatches'])

    peak20 = max((sum(t <= other < t + 20_000 for other in times) for t in times), default=0)
    valid = [int(s['publicMs']) for s in spoken if s['grade'] == 'E']
    return dict(
        max_public_in_20s=peak20, public_chars=sum(int(s['textChars']) for s in spoken),
        max_valid_gap_s=max(((b - a) / 1000 for a, b in zip(valid, valid[1:])), default=None),
        requests=len(opportunities), on_step=sum(s['visible'] for s in opportunities),
        on_step_valid=sum(s['grade'] == 'E' for s in opportunities),
        misses=missing, text_on_next_step=delayed, longest_miss=max_run, public=len(spoken),
        grades=dict(Counter(s['grade'] for s in spoken)),
        chars_in_replies=sum(int(s['textChars']) for s in spoken if s['prompt']),
        dynamic_bytes=sum(int(s['bytes']) for s in steps),
        peak_bytes=max((int(s['liveBytes']) for s in steps), default=0),
        longest_unprompted_streak=longest(steps, lambda s: s['visible'] and not s['cue']),
        longest_read_streak=longest(steps, batch_note),
        longest_unprompted_read_streak=longest(steps, lambda s: batch_note(s) and not s['cue']),
        gaps_under_45s=sum(g < 45 for g in intervals),
        gaps_45_to_90s=sum(45 <= g <= 90 for g in intervals),
        gaps_over_90s=sum(g > 90 for g in intervals),
        median_gap_s=round(median(intervals), 3) if intervals else None,
        longest_gap_s=max(intervals, default=None),
        global_numbers=sum(bool(s['totals']) for s in spoken),
        wrong_global=[s['i'] for s in spoken if s['totals'] and s['totals']['wrong']],
    )


def sections(steps, limit):
    # Include the step returning the last common batch. Its speech is still
    # evaluated against only the batches returned BEFORE the step began.
    paired = steps[:next(s['i'] for s in steps if str(limit) in s['readBatches'].split('|'))]
    return {
        'all': steps,
        'after_2_folds': [s for s in steps if int(s['phase']) >= 2],
        'after_8_dynamic_in_turn': [s for s in steps if s['last_message'] - bool(s['cue']) >= 8],
        'after_8_requests_in_turn': [s for s in steps if s['last_request'] - bool(s['ask']) >= 8],
        'before_40': [s for s in steps if s['done'] < 40],
        'after_40': [s for s in steps if s['done'] >= 40],
        'handoff': [s for s in steps if s['done'] == 40],
        'after_40_reading': [s for s in steps if s['done'] > 40],
        'paired': paired,
        'paired_after_40': [s for s in paired if s['done'] >= 40],
        'paired_after_52': [s for s in paired if s['done'] >= 52],
    }


def main():
    samples = {v: sample(v) for v in PREFIX}
    common = min(pages for _, pages, _ in samples.values())
    results = {}
    for v, (steps, pages, folds) in samples.items():
        results[v] = dict(steps=len(steps), pages=pages, folds=folds, paired_pages=common,
                          dynamic_bytes=sum(int(s['bytes']) for s in steps),
                          peak_bytes=max(int(s['liveBytes']) for s in steps),
                          dynamic_messages=sum(bool(s['cue']) for s in steps),
                          short18=[(s['i'], s['cue'], s['grade']) for s in steps
                                   if int(s['bytes']) == 18 and s['prompt']],
                          breakdown={k: summarize(t) for k, t in sections(steps, common).items()})
    print(json.dumps(results, indent=2))


if __name__ == '__main__':
    main()
