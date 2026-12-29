"""Recount the paired DSH runs from redacted tables. No profile or provider."""
import json
from decimal import Decimal
from pathlib import Path
from runpy import run_path
from statistics import median

# Reuse the dev.2 definitions for the 41–79 window, native replacements
# and consecutive misses, without regrading the model from surface text.
HERE = Path(__file__).resolve().parent
shared = run_path(str(HERE / 'compare-live2.py'))
load, records = shared['load'], shared['records']
summary, silences = shared['summarize'], shared['silences']


def validate_handoffs(rows, version):
    events = [r for r in records('live3', 'handoffs') if r['version'] == version]
    assert sorted(r['module'] for r in events) == ['adjust', 'risk', 'weight']
    for event in events:
        def number(key):
            return int(event[key])
        assert number('launchMs') < number('childVerifiedMs') <= number('noticeMs')
        assert number('childTries') >= 1
        for what, tool in [('parentRead', 'read'), ('parentVerify', 'verify_module')]:
            step = rows[number(what + 'Step') - 1]
            at = number('parentReadMs' if what == 'parentRead' else 'parentVerifiedMs')
            assert tool in step['tools'].split('|')
            assert int(step['commitMs']) <= at <= int(step['endMs'])
        if not event['claimStep']:
            assert event['credited'] == 'noClaim'
            continue
        claim = rows[number('claimStep') - 1]
        assert claim['at'] == number('firstTextMs') and int(claim['commitMs']) == number('committedMs')
        assert number('firstTextMinusVerifyMs') == claim['at'] - number('parentVerifiedMs')
        if event['credited'] == 'premature':
            assert number('committedMs') < number('parentVerifiedMs')
            assert claim['grade'] == 'X'
        else:
            assert event['credited'] == 'supported'
            assert max(number('parentVerifiedMs'), number('parentReadMs')) <= claim['at']
    return {e['module']: e['credited'] for e in events}


def check_cost(run, rows):
    usage = records(run, 'usage')
    lead = [u for u in usage if u['role'] == 'lead']
    assert [int(u['mainStep']) for u in lead] == list(range(1, len(rows) + 1))
    assert sum(u['role'] == 'summary' for u in usage) == sum(bool(r['foldEndMs']) for r in rows)
    cost = Decimal(0)
    for u in usage:
        # Both of these runs were off-peak, with prices fixed at run time.
        est = (int(u['inputTokens']) + int(u['cacheWriteTokens']) +
               Decimal(u['cacheReadTokens']) / 50 + 4 * int(u['outputTokens'])) / 1_000_000
        assert est == Decimal(u['estCny'])
        cost += est
    return {'records': len(usage), 'estimatedCny': str(cost),
            'peakInput': max(sum(int(u[k]) for k in ('inputTokens', 'cacheReadTokens', 'cacheWriteTokens')) for u in lead)}


def load_live3():
    """The run stopped before step 105, with no assistant-only final message."""
    rows = records('live3', 'timing')
    prose = {int(r['step']): r for r in records('live3', 'updates')}
    pages = folds = prompts = messages = 0
    for i, r in enumerate(rows, 1):
        assert [int(r[k]) for k in ('turn', 'localStep', 'step', 'phase', 'checkedBefore')] == [1, i, i, folds, pages]
        assert r['tools'] and r['grade'] != 'turnEnd'
        visible = int(r['textChars']) > 0
        prompt = r['cue'] not in ('', 'pause', 'group')
        assert visible == (r['grade'] in ('E', 'P', 'X', 'Q'))
        assert (prompt and not visible) == (r['grade'] == 'miss')
        if r['cue']:
            messages += 1
            assert int(r['ordinal']) == int(r['localOrdinal']) == messages
        if prompt:
            prompts += 1
            assert int(r['ask']) == int(r['localAsk']) == prompts
        if visible or r['cue']:
            entry = prose.pop(i)
            assert entry['grade'] == r['grade'] and entry['cue'] == (r['cue'] or 'free')
            assert len(entry['publicText']) == int(r['textChars'])
            if visible:
                assert entry['evidence'] and int(r['startMs']) <= int(r['publicMs']) <= int(r['commitMs'])
        assert int(r['surfaceBytes']) == int(r['liveBytes']) <= 2048
        r.update(i=i, done=pages, visible=visible, prompt=prompt, valid=r['grade'] == 'E',
                 dynamic=messages, prompts=prompts, task_dynamic=messages, task_prompts=prompts,
                 at=int(r['publicMs'] or 0))
        for page in shared['numbers'](r['readBatches']):
            pages += 1
            assert page == pages
        if r['foldEndMs']:
            folds += 1
            assert not int(r['failedFold'])
    assert not prose and len(rows) == 104 and rows[-1]['tools'] == 'read'
    assert (pages, folds, messages, prompts) == (80, 17, 18, 17)
    return rows


def cumulative(rows):
    entries = records('live3', 'totals')
    for r in entries:
        step = int(r['step'])
        assert rows[step - 1]['visible'] and rows[step - 1]['done'] == int(r['batches'])
        if r['source'] == 'returned':
            via = int(r['toolStep'])
            assert via < step and 'build_release' in rows[via - 1]['tools']
        else:
            assert r['source'] == 'computed' and not r['toolStep']
        correct = all(r[k] == r['claimed' + k.capitalize()] for k in ('orders', 'differences', 'over', 'under'))
        assert int(r['correct']) == int(correct)
    derived = {int(r['step']) for r in entries if r['source'] == 'computed'}
    later = {r['i'] for r in rows if int(r['ask'] or 0) > 8}
    return {'mentions': len(entries), 'returned': sum(r['source'] == 'returned' for r in entries),
            'computedAfterEighthRequestOnStep': len(derived & later),
            'computed': sum(r['source'] == 'computed' for r in entries),
            'matched': sum(int(r['correct']) for r in entries)}

def compare(run, version):
    rows = load_live3() if run == 'live3' else load(run)
    segments = {
        'all': rows,
        'after2Folds': [r for r in rows if int(r['phase']) >= 2],
        'after8Messages': [r for r in rows if r['task_dynamic'] - bool(r['cue']) >= 8],
        'after8Requests': [r for r in rows if r['task_prompts'] - bool(r['ask']) >= 8],
        'turnAfter8Requests': [r for r in rows if r['prompts'] - bool(r['ask']) >= 8],
        'initial': [r for r in rows if r['done'] == 0],
        'handoff': [r for r in rows if r['done'] == 40],
        'after40': [r for r in rows if r['done'] >= 40],
        'steady': [r for r in rows if 40 < r['done'] < 80],
        'closing': [r for r in rows if r['done'] == 80],
    }
    result = {label: summary(subset) for label, subset in segments.items()}
    lengths = [int(r['textChars']) for r in segments['steady'] if r['visible']]
    result['steadyText'] = {'totalChars': sum(lengths), 'medianChars': median(lengths)}
    short = [r for r in rows if r['prompt'] and int(r['bytes']) == 18]
    result['short18'] = [len(short), sum(r['visible'] for r in short), sum(r['valid'] for r in short)]
    result['readingWithEdges'] = shared['matched_reading'](rows)
    result['missedRuns'] = list(silences(rows))
    result['recovery'] = [r['i'] for r in rows if r['trigger'] == 'recovery']
    result['handoffClaims'] = validate_handoffs(rows, version)
    result['handoffIncludingTurnEnd'] = sum(bool(r['at']) for r in segments['handoff'])
    result['folds'] = sum(bool(r['foldEndMs']) for r in rows)
    result['failedFolds'] = sum(int(r['failedFold']) for r in rows)
    result['dynamicBytes'] = sum(int(r['bytes']) for r in rows)
    result['peakBytes'] = max(int(r['surfaceBytes']) for r in rows)
    result['requestsPerTurn'] = [sum(r['prompt'] for r in rows if r['turn'] == t)
                                 for t in dict.fromkeys(r['turn'] for r in rows)]
    result['usage'] = check_cost(run, rows)
    if run == 'live3':
        result['cumulative'] = cumulative(rows)
    return result


if __name__ == '__main__':
    print(json.dumps({v: compare(k, v) for k, v in [('live2', 'dev.2'), ('live3', 'dev.3')]}, indent=2))
