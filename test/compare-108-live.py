"""Compare two isolated official runs without sending requests or opening DSH."""
import csv
import json
import subprocess
import sys
from collections import Counter
from decimal import Decimal
from itertools import groupby
from pathlib import Path
from statistics import median

COMPAT = Path(__file__).resolve().parents[1] / 'compat'


def read(prefix, kind):
    with (COMPAT / f'{prefix}-{kind}.csv').open(encoding='utf-8-sig', newline='') as stream:
        return list(csv.DictReader(stream))


def gaps(times):
    return [b - a for a, b in zip(times, times[1:])]


def peak(times, window):
    return max((sum(t <= u < t + window for u in times) for t in times), default=0)


def hits(rows):
    # These are message counts, not estimates of model reliability.
    cues = [r for r in rows if r['ask'] and r['grade'] != 'turnEnd']
    return [sum(r['grade'] == 'E' for r in cues), len(cues)]


def compare(prefix, through):
    rows = read(prefix, 'timing')
    updates = read(prefix, 'updates')
    uses = read(prefix, 'usage')
    by_step = {int(x['step']): x for x in updates}
    assert len(updates) == len(by_step)
    assert len(rows) == sum(x['role'] == 'lead' for x in uses)
    counts = Counter(x['role'] for x in uses)
    amount = Decimal(0)
    total = hits_total = largest = 0
    for i, u in enumerate(uses, 1):
        assert int(u['request']) == i
        uncached = int(u['inputTokens']) + int(u['cacheWriteTokens'])
        cached = int(u['cacheReadTokens'])
        out = int(u['outputTokens'])
        cny = (uncached + Decimal(cached) / 50 + 4 * out) / 1_000_000
        assert cny == Decimal(u['estCny'])
        amount += cny
        hits_total += cached
        total += uncached + cached
        if u['role'] == 'lead':
            largest = max(largest, uncached + cached)

    pending = {}
    folds = pages = prompts = messages = 0
    for i, r in enumerate(rows, 1):
        assert i == int(r['step']) and r['turn'] == '1'
        assert int(r['phase']) == folds and int(r['checkedBefore']) == pages
        r['n'], r['done'], r['at'] = i, pages, int(r['publicMs'] or -1)
        r['visible'] = bool(r['publicMs'] and r['tools'])
        r['valid'] = r['grade'] == 'E'
        assert not r['valid'] or r['visible']
        if r['cue'] or r['publicMs']:
            u = by_step[i]
            for key in ('grade', 'phase', 'checkedBefore', 'ask', 'ordinal', 'bytes'):
                assert u[key] == r[key], (i, key)
            if r['publicMs']:
                assert int(Decimal(u['textSec']) * 1000) == r['at']
                assert int(r['startMs']) <= r['at'] <= int(r['commitMs'])
        if r['cue']:
            messages += 1
            assert int(r['ordinal']) == messages
            assert bool(r['ask']) == (r['cue'] not in ('pause', 'group'))
            if r['ask']:
                prompts += 1
                assert prompts == int(r['ask'])
            pending[messages] = int(r['bytes'])
        assert int(r['surfaceBytes']) == int(r['liveBytes']) == sum(pending.values()) <= 2048
        assert int(r['surfaceCount']) == int(r['liveCount']) == len(pending) <= 64
        if r['foldEndMs']:
            folds += 1
            assert r['failedFold'] == '0'
            removed = list(map(int, filter(None, r['removedOrdinals'].split('|'))))
            assert sum(pending.pop(n) for n in removed) == int(r['returnedBytes'])
            assert sum(pending.values()) == int(r['remainingBytes'])
        if r['readBatches']:
            assert int(r['readBatches']) == pages + 1
            pages += 1
    assert 41 < through <= pages <= 80 and counts['summary'] == folds
    if pages == 80:
        assert rows[-1]['grade'] == 'turnEnd'
    else:
        assert rows[-1]['tools'] == 'read' and not rows[-1]['endMs']
        assert all(r['endMs'] for r in rows[:-1])
    assert set(by_step) == {r['n'] for r in rows if r['cue'] or r['publicMs']}

    def post(key):
        eighth = next((r['n'] for r in rows if r[key] == '8'), None)
        return None if eighth is None else hits(rows[eighth:])

    start = next(int(r['commitMs']) for r in rows if r['readBatches'] == '41')
    stop = next(int(r['endMs']) for r in rows if r['readBatches'] == str(through))
    mid = [r for r in rows if 40 < r['done'] < through]
    mid_e = [r for r in mid if r['valid']]
    times = [r['at'] for r in mid_e]
    intervals = gaps([start, *times, stop])
    assert min(intervals) >= 0 and sum(intervals) == stop - start
    visible = [r for r in rows if r['visible']]
    tail = [r['at'] for r in visible if r['done'] == 80]
    runs = [list(g) for k, g in groupby(rows, lambda r: r['visible'] and not r['ask']) if k]
    longest = max(runs, key=len)
    late = {
        'E': len(mid_e), 'askHits': hits(mid), 'outsideAsk': sum(not r['ask'] for r in mid_e),
        'totalChars': sum(int(r['textChars']) for r in mid_e),
        'medianChars': median(int(r['textChars']) for r in mid_e) if mid_e else None,
        'completedLaneSteps': [r['done'] for r in mid_e if not r['done'] % 4],
        'maxGapMs': max(intervals), 'over90s': sum(d > 90000 for d in intervals),
        'under30sBetween': sum(d < 30000 for d in gaps(times)),
        'medianGapMs': median(gaps(times)) if len(times) >= 2 else None,
        'peak60s': peak(times, 60000), 'durationMs': stop - start,
    }
    result = {
        'usage': dict(counts), 'estimatedCny': str(amount), 'peakLeadInput': largest,
        'inputTokens': total, 'cachedTokens': hits_total, 'hitPercent': round(100 * hits_total / total, 2),
        'folds': folds, 'failed': sum(int(r['failedFold']) for r in rows),
        'cueBytes': sum(int(r['bytes']) for r in rows), 'peakBytes': max(int(r['surfaceBytes']) for r in rows),
        'pauseAndGroup': [r['n'] for r in rows if r['cue'] in ('pause', 'group')],
        'asks': hits(rows), 'after2Folds': hits([r for r in rows if int(r['phase']) >= 2]),
        'after8Messages': post('ordinal'), 'after8Asks': post('ask'),
        'short18': hits([r for r in rows if r['bytes'] == '18']),
        'grades': dict(Counter(r['grade'] for r in visible)),
        'longestUnpromptedRun': [len(longest), longest[0]['n'], longest[-1]['n']],
        'maxPublicGapMs': max(gaps([r['at'] for r in visible])),
        'matchedReading': late, 'tail': len(tail) if pages == 80 else None,
        'peak20sTail': peak(tail, 20000) if pages == 80 else None,
    }
    if prefix == 'dsh-108-live':
        batches = read(prefix, 'batches')
        assert pages == len(batches)
        previous = None
        same, pure, seen = [], [], []
        totals = Counter()
        for i, b in enumerate(batches, 1):
            step = int(b['readStep'])
            r = rows[step - 1]
            assert str(i) == b['batch'] == r['readBatches']
            assert int(r['commitMs']) <= int(b['receiptMs']) <= int(r['endMs'])
            assert int(b['orders']) == 20
            key = tuple(b[k] for k in ['lane', 'orders', 'diffs', 'over', 'under'])
            assert int(b['sameAsPriorInLane']) == (key == previous)
            previous = key
            totals.update({k: int(b[k]) for k in ('diffs', 'over', 'under')})
            if i % 4 == 0:
                assert [totals[k] for k in ('diffs', 'over', 'under')] == [
                    int(b[k]) for k in ('laneDiffs', 'laneOver', 'laneUnder')]
                expected = 0 if not totals['diffs'] else 1 + (totals['over'] + totals['under'] >= 3000)
                assert expected == int(b['laneRisk'])
                totals.clear()
            if 41 <= i < through and step < len(rows) and rows[step]['valid']:
                seen.append(i)
                if b['sameAsPriorInLane'] == '1' and i - 1 in seen:
                    same.append(i)
                    if i % 4:
                        pure.append(i)
        late['immediateAfterBatch'] = len(seen)
        late['sameBatchFigures'] = same
        late['sameFiguresBeforeLineEnd'] = pure
        messages = read(prefix, 'steering')
        assert len(messages) == 8
        n = {x['id']: int(x['acceptedStep']) for x in messages}
        assert n['pair1'] == n['pair2'] == n['burst'] - 1
        quiet = rows[n['mute'] - 1:n['resume'] - 1]
        result['muted'] = {
            'steps': len(quiet), 'cues': sum(bool(r['cue']) for r in quiet),
            'visible': sum(r['visible'] for r in quiet),
        }
        after = [r for r in rows[n['resume'] - 1:] if r['valid']]
        deltas = gaps([r['at'] for r in after])
        result['resumed'] = {
            'valid': len(after), 'maxGapMs': max(deltas),
            'under30sBetween': sum(d < 30000 for d in deltas),
            'asks': hits(rows[n['resume'] - 1:]),
        }
        assert not result['muted']['cues'] and not result['muted']['visible']
        result['steering'] = {}
        for x in messages:
            i = n[x['id']]
            assert rows[i - 1]['done'] == int(x['duringBatch']) and not rows[i - 1]['cue']
            boundary = next((j for j in n.values() if j > i), len(rows) + 1)
            # Before the next separate input. Multiple inputs can share a response.
            section = rows[i - 1:boundary - 1]
            first = next((r for r in section if r['valid']), None)
            seen = int(x['acceptedMs'])
            result['steering'][x['id']] = {
                'step': i, 'queueMs': seen - int(x['sentMs']),
                'firstE': first['n'] if first else None, 'waitMs': first['at'] - seen if first else None,
                'directAsks': hits(section), 'visible': sum(r['visible'] for r in section),
            }
    return result


def replay(args):
    """Use actual, already public prose for all six fixed histories."""
    inputs = {}
    for key in ('official', 'confirm', 'live2', 'live3', 'live4', 'live'):
        prefix = 'dsh-108-live' if key == 'live' else f'dsh-107-{key}'
        prose = {int(r['step']): r['publicText'] for r in read(prefix, 'updates') if r['publicText']}
        for r in read(prefix, 'timing'):
            assert len(prose.get(int(r['step']), '')) == int(r['textChars'])
        inputs[key] = prose
    script = Path(__file__).with_name('replay-108-live.mjs')
    subprocess.run(['node', str(script), '--prose', *args],
                   input=json.dumps(inputs).encode('utf-8'), check=True)


if __name__ == '__main__' and sys.argv[1:2] == ['--replay']:
    replay(sys.argv[2:])
elif __name__ == '__main__':
    end = len(read('dsh-108-live', 'batches'))
    for name in ['dsh-107-live4', 'dsh-108-live']:
        print(name, json.dumps(compare(name, end), ensure_ascii=False, indent=2))
