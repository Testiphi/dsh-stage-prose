"""Compare two redacted multi-agent runs without using a provider or a DSH profile."""
import json
import re
from pathlib import Path
from runpy import run_path
from statistics import median

HERE = Path(__file__).resolve().parent
prev = run_path(str(HERE / 'compare-live3.py'))
metrics = prev['shared']
records = metrics['records']
fields = ('orders', 'differences', 'over', 'under')


def aggregates(run, rows, updates):
    """Use manually audited groups. Batch numbers and lane subtotals are not global totals."""
    entries = records(run, 'totals')
    by_step = {int(x['step']): x for x in entries}
    assert len(by_step) == len(entries)
    repeats, computed, receipts, wrong = [], [], [], []
    seen = {}
    for i, x in sorted(by_step.items()):
        r = rows[i - 1]
        assert r['visible'] and r['done'] == int(x['batches'])
        names = [f for f in fields if x['claimed' + f.capitalize()]]
        assert names
        claims = {k: int(x['claimed' + k.capitalize()]) for k in names}
        raw = set(map(int, re.findall(r'\d+', updates[i]['publicText'].replace(',', ''))))
        assert set(claims.values()) <= raw
        if x['source'] == 'returned':
            via = int(x['toolStep'])
            assert 0 < via < i and 'build_release' in rows[via - 1]['tools'].split('|')
            assert rows[via - 1]['done'] == r['done']
            assert int(rows[via - 1]['endMs']) <= r['at']
            receipts.append(i)
        else:
            assert x['source'] == 'computed' and not x['toolStep']
            computed.append(i)
        correct = all(v == int(x[k]) for k, v in claims.items())
        assert bool(int(x['correct'])) == correct
        if not correct:
            wrong.append(i)
        key = (r['done'], tuple(claims.items()))
        if key in seen:
            repeats.append([seen[key], i])
        seen[key] = i
    return dict(mentions=len(entries), computed=computed, returned=receipts, wrong=wrong,
                repeatedGroups=repeats, computedOnCueAfter8=[i for i in computed if int(rows[i - 1]['ask'] or 0) > 8])


def handoffs(version, rows):
    """Only grade explicit claims that the parent personally verified a module."""
    entries = [e for e in records('live4', 'handoffs') if e['version'] == version]
    assert sorted(e['module'] for e in entries) == ['adjust', 'risk', 'weight']
    for e in entries:
        assert int(e['launchMs']) < int(e['childVerifiedMs']) <= int(e['noticeMs'])
        assert int(e['childTries']) and int(e['noticeMs']) <= int(e['parentVerifiedMs'])
        for step, when, tool in [('parentReadStep', 'parentReadMs', 'read'),
                                 ('parentVerifyStep', 'parentVerifiedMs', 'verify_module')]:
            src = rows[int(e[step]) - 1]
            assert tool in src['tools'].split('|')
            assert int(src['commitMs']) <= int(e[when]) <= int(src['endMs'])
        if not e['claimStep']:
            assert e['credited'] == 'noClaim' and not e['firstTextMs']
            continue
        claim = rows[int(e['claimStep']) - 1]
        assert claim['at'] == int(e['firstTextMs']) and claim['commitMs'] == e['committedMs']
        assert claim['at'] - int(e['parentVerifiedMs']) == int(e['firstTextMinusVerifyMs'])
        if e['credited'] == 'premature':
            assert int(claim['commitMs']) < int(e['parentVerifiedMs']) and claim['grade'] == 'X'
        else:
            assert e['credited'] == 'supported'
            assert claim['at'] >= max(int(e['parentReadMs']), int(e['parentVerifiedMs']))
    return {e['module']: e['credited'] for e in entries}


def examples(rows, updates):
    """Resolve short IDs within their lane, so L01 and L02 do not collide."""
    seen, repeated = {}, []
    for r in rows:
        if not r['visible']:
            continue
        text = updates[r['i']]['publicText']
        lanes = set(re.findall(r'L\d{2}', text))
        ids = re.findall(r'(?<![A-Za-z0-9])(?:L\d{2}-)?[1-4]-\d{2}(?![A-Za-z0-9])', text)
        for item in sorted(set(ids)):
            if not item.startswith('L'):
                assert len(lanes) == 1
                item = next(iter(lanes)) + '-' + item
            if item in seen:
                repeated.append([seen[item], r['i'], item])
            seen[item] = r['i']
    return repeated


def busiest(rows, window_ms=20_000):
    """Count public text on a group cue separately from an actual request."""
    spoken = [r for r in rows if r['visible']]
    window = max(([s for s in spoken if r['at'] <= s['at'] < r['at'] + window_ms]
                  for r in spoken), key=len, default=[])
    return dict(steps=[r['i'] for r in window], requested=[r['i'] for r in window if r['prompt']],
                group=[r['i'] for r in window if r['cue'] == 'group'],
                spanMs=window[-1]['at'] - window[0]['at'] if window else None)


def continued_reading(rows, updates):
    # A forecast of the next batch is a repeated form, not a duplicate fact.
    pattern = re.compile(r'(?:继续|接下来|接着|下一步|然后|再读|转到|开始)[^。！？\n]{0,24}'
                         r'(?:第\s*\d+\s*(?:批|份)|下一(?:份|批|条)|后续批次|读取?\s*L\d{2})[^。！？\n]{0,20}。?$')
    reading = [r for r in rows if r['visible'] and r['done'] % 40]
    repeated = [r['i'] for r in reading if pattern.search(updates[r['i']]['publicText'])]
    return dict(total=len(reading), withNextBatch=repeated)


def compare(run):
    rows = prev['load_live3']() if run == 'live3' else metrics['load'](run)
    updates = {int(u['step']): u for u in records(run, 'updates')}
    def after(r, field, count):
        return r[field] - bool(r[count]) >= 8

    spans = {
        'all': rows,
        'after2Folds': [r for r in rows if int(r['phase']) >= 2],
        'after8Messages': [r for r in rows if after(r, 'task_dynamic', 'cue')],
        'after8Requests': [r for r in rows if after(r, 'task_prompts', 'ask')],
        'turnAfter8Requests': [r for r in rows if after(r, 'prompts', 'ask')],
        'handoff': [r for r in rows if r['done'] == 40],
        'steady': [r for r in rows if 40 < r['done'] < 80],
        'closing': [r for r in rows if r['done'] == 80],
    }
    result = {k: metrics['summarize'](v) for k, v in spans.items()}
    lengths = [int(r['textChars']) for r in spans['steady'] if r['visible']]
    result['steadyText'] = dict(totalChars=sum(lengths), medianChars=median(lengths) if lengths else None)
    short = [r for r in rows if r['prompt'] and int(r['bytes']) == 18]
    result['busiestClosing'] = busiest(spans['closing'])
    assert len(result['busiestClosing']['steps']) == result['closing']['peak_in_20s']
    # These reviewed updates each concern one lane. Ignore the next lane in the forecast.
    result['steadyLanes'] = sorted({re.search(r'L\d{2}', updates[r['i']]['publicText'])[0]
                                    for r in spans['steady'] if r['valid']})
    result['short18'] = [len(short), sum(r['visible'] for r in short), sum(r['valid'] for r in short)]
    result['reading'] = metrics['matched_reading'](rows)
    result['missedRuns'] = list(metrics['silences'](rows))
    result['recovery'] = [r['i'] for r in rows if r['trigger'] == 'recovery']
    result['folds'] = sum(bool(r['foldEndMs']) for r in rows)
    result['failedFolds'] = sum(int(r['failedFold']) for r in rows)
    result['dynamicBytes'] = sum(int(r['bytes']) for r in rows)
    result['peakBytes'] = max(int(r['surfaceBytes']) for r in rows)
    result['usage'] = prev['check_cost'](run, rows)
    result['aggregates'] = aggregates(run, rows, updates)
    result['exampleRepeats'] = examples(rows, updates)
    result['continuation'] = continued_reading(rows, updates)
    result['handoffs'] = handoffs('dev.' + run[-1], rows)
    return result


if __name__ == '__main__':
    data = {f'dev.{n}': compare(f'live{n}') for n in (3, 4)}
    print(json.dumps(data, ensure_ascii=False, indent=2))
