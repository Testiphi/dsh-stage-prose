"""Re-run the delta replay with recorded public prose and two independent edits.

Only test inputs are shortened. The plugin never modifies an assistant reply.
Run: python -B test/compare-delta.py [DEV3_DIR [CANDIDATE_DIR]]
"""
import json
import subprocess
import sys
from pathlib import Path
from runpy import run_path

HERE = Path(__file__).resolve().parent
records = run_path(str(HERE / 'compare-live2.py'))['records']


def inputs(name):
    rows = records(name, 'timing')
    original = {int(r['step']): r['publicText'] for r in records(name, 'updates') if r['publicText']}
    for r in rows:
        assert len(original.get(int(r['step']), '')) == int(r['textChars'])
    return {'original': original}


def cut(text, first, through):
    start = text.index(first)
    end = text.index(through, start) + len(through)
    assert text.count(first) == 1 and start > 0
    return text[:start] + text[end:]


def variants(data):
    # These eight incorrect totals were separately checked against the
    # original evidence. Step 48 also claimed an edit too early. Leave that
    # other error in the replay and never promote a historical grade.
    first = data['official']['original']
    wrong = {
        31: ('累计', '6663；'), 35: ('累计', '6663，'), 39: ('累计', '6663；'),
        41: ('，累计', '6723'), 43: ('累计', '6763；'), 48: ('累计', '6923 分；'),
        68: ('；累计', '131 笔'), 72: ('；累计', '163 笔'),
    }
    data['official']['local'] = {i: cut(first[i], *span) for i, span in wrong.items()}
    assert '现已更新' in data['official']['local'][48]
    last = data['live3']
    original = last['original']
    totals = {int(r['step']): r for r in records('live3', 'totals')}
    computed = {i for i, r in totals.items() if r['source'] == 'computed'}
    assert computed == {47, 59, 63, 67, 71, 75, 79, 83, 87, 91, 95}
    assert set(totals) - computed == {54, 96}
    # Keep all original observations, including zero discrepancies and the
    # user's first verified totals. Remove only the annotated aggregate spans.
    local = {}
    for i in computed:
        text = original[i]
        if i == 47:
            local[i] = cut(text, '800 单', '6923 分；')
        else:
            if i == 95:
                local[i] = cut(text, '，累计', '21682 分')
            else:
                local[i] = cut(text, '累计', '分；' if i == 59 else '分。')
        for field in ('claimedOrders', 'claimedDifferences', 'claimedOver', 'claimedUnder'):
            assert totals[i][field] in text
        assert '累计' not in local[i]
    last['local'] = local

    # This is a separate replay, starting from the unedited record. Never
    # drop both mentions of a total as a consequence of deduplication.
    for before, after in [(47, 54), (95, 96)]:
        assert int(totals[after]['toolStep']) == after - 1
        for field in ('claimedOrders', 'claimedDifferences', 'claimedOver', 'claimedUnder'):
            assert totals[before][field] == totals[after][field]
    assert all('L17-1-05' in original[i] for i in [81, 83])
    last['repeated'] = {
        54: cut(original[54], '，累计', '6923 分'),
        83: cut(original[83], '；该线路差异实例', '1309 分'),
        96: cut(original[96], '汇总为', '21682 分，'),
    }
    assert '3 份规则校验通过' in last['repeated'][54]
    assert '少收 350 分' in last['repeated'][83]
    assert 'ship=false' in last['repeated'][96]
    older = data['confirm']['original']
    assert all('6760 分' in older[i] and '6923 分' in older[i] for i in [48, 55])
    data['confirm']['local'] = {48: cut(older[48], '；前 40 批累计', '6923 分')}
    data['confirm']['repeated'] = {55: cut(older[55], '；前半程汇总', '6923 分')}


if __name__ == '__main__':
    payload = {key: inputs(key) for key in ('official', 'confirm', 'live2', 'live3')}
    variants(payload)
    subprocess.run(['node', str(HERE / 'replay-delta.mjs'), '--prose', *sys.argv[1:]],
                   input=json.dumps(payload).encode(), check=True)
