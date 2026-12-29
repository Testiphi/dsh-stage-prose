"""Offline comparison of the two 80-batch DSH runs. Read manual grades, never infer them."""
import csv
import json
from collections import Counter
from decimal import Decimal
from itertools import groupby
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "compat"
QUIET = {"pause", "group"}


def records(run, table):
    with (ROOT / f"dsh-107-{run}-{table}.csv").open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def numbers(value):
    return [int(x) for x in value.split("|") if x]


def load(run):
    rows = records(run, "timing")
    messages = records(run, "updates")
    by_step = {int(m["step"]): m for m in messages}
    assert len(messages) == len(by_step)
    live = {}
    surface = {}
    phase = done = dynamic = asks = 0
    turn = 0
    for i, r in enumerate(rows, 1):
        if int(r["turn"]) != turn:
            turn += 1
            live.clear()
            local = count = prompts = 0
        local += 1
        assert [int(r[k]) for k in ("turn", "localStep", "step", "phase", "checkedBefore")] == [
            turn, local, i, phase, done]
        cue, grade = r["cue"], r["grade"]
        size = int(r["bytes"])
        assert bool(size) == bool(cue)
        if cue:
            dynamic += 1
            count += 1
            assert int(r["ordinal"]) == dynamic and int(r["localOrdinal"]) == count
            assert (int(r["level"]) == 0) == (cue in QUIET)
            live[dynamic] = size
            surface[dynamic] = size
        if cue and cue not in QUIET:
            asks += 1
            prompts += 1
            assert int(r["ask"]) == asks and int(r["localAsk"]) == prompts
        else:
            assert not r["ask"] and not r["localAsk"]
        assert len(live) == int(r["liveCount"]) <= 64
        assert sum(live.values()) == int(r["liveBytes"]) <= 2048
        assert len(surface) == int(r.get("surfaceCount", r["liveCount"]))
        assert sum(surface.values()) == int(r.get("surfaceBytes", r["liveBytes"]))
        if r["foldEndMs"]:
            assert not int(r["failedFold"])
            phase += 1
            assert sum(live.pop(k) for k in numbers(r["removedOrdinals"])) == int(r["returnedBytes"])
            for k in numbers(r["removedOrdinals"]) + numbers(r.get("priorOrdinalsRemoved", "")):
                assert k not in live and surface.pop(k) > 0
            assert sum(live.values()) == int(r["remainingBytes"])
        else:
            assert not any(r[k] for k in ("removedOrdinals", "returnedBytes", "remainingBytes"))
            assert not r.get("priorOrdinalsRemoved")
        if int(r.get("failedBeforeNextTurnStep", 0)):
            assert int(r["failedFold"]) and grade == "turnEnd" and int(rows[i]["turn"]) == turn + 1
        visible = bool(int(r["textChars"]) and r["tools"])
        prompt = bool(r["ask"] and r["tools"])
        assert visible == (grade in {"E", "Q", "P", "X"})
        assert (prompt and not visible) == (grade == "miss")
        if cue or visible or grade == "turnEnd":
            m = by_step.pop(i)
            for k in ("turn", "localStep", "grade", "checkedBefore", "phase", "bytes", "ordinal", "ask"):
                assert m[k] == r[k]
            assert m["cue"] == (cue or ("free" if visible else "turnEnd"))
            assert len(m["publicText"]) == int(r["textChars"])
            if visible:
                assert m["evidence"]
                assert int(r["startMs"]) <= int(r["publicMs"]) <= int(r["commitMs"])
                assert Decimal(m["textSec"]) * 1000 == int(r["publicMs"])
        r.update(i=i, done=done, visible=visible, prompt=prompt, valid=grade == "E",
                 dynamic=count, prompts=prompts, at=int(r["publicMs"] or 0),
                 task_dynamic=dynamic, task_prompts=asks)
        for page in numbers(r["readBatches"]):
            done += 1
            assert done == page
    assert not by_step and done == 80 and rows[-1]["grade"] == "turnEnd"
    return rows


def intervals(rows, key):
    # Each turn has its own eighth cue. Do not count an excluded prefix of
    # another turn as silence between these otherwise disjoint windows.
    gaps = []
    for _, group in groupby(enumerate(rows), key=lambda item: item[1]["i"] - item[0]):
        times = [r["at"] for _, r in group if r[key]]
        gaps.extend((b - a) / 1000 for a, b in zip(times, times[1:]))
    return gaps


def silences(rows):
    """An unprompted update also ends a missed-request streak."""
    previous = None
    missed = []
    last = None
    for r in rows:
        if last is not None and r["i"] != last + 1:
            if missed:
                yield dict(misses=[x["i"] for x in missed], next_step=None)
                missed.clear()
            previous = None
        last = r["i"]
        if r["visible"]:
            if missed:
                first = missed[0]
                yield dict(misses=[x["i"] for x in missed], next_step=r["i"], valid=r["valid"],
                           gap_s=(r["at"] - previous["at"]) / 1000 if previous else None,
                           first_miss_to_text_s=(r["at"] - int(first["startMs"])) / 1000,
                           last_miss_to_text_s=(r["at"] - int(missed[-1]["startMs"])) / 1000)
                missed.clear()
            previous = r
        elif r["prompt"]:
            missed.append(r)
    if missed:
        yield dict(misses=[x["i"] for x in missed], next_step=None)


def summarize(rows):
    spoken = [r for r in rows if r["visible"]]
    prompted = [r for r in rows if r["prompt"]]
    dense = [sum(a["at"] <= b["at"] < a["at"] + 20_000 for b in spoken) for a in spoken]
    return dict(asks=len(prompted), on_step=sum(r["visible"] for r in prompted),
                on_step_valid=sum(r["valid"] for r in prompted), updates=len(spoken),
                valid=sum(r["valid"] for r in spoken),
                grades=dict(Counter(r["grade"] for r in spoken)), peak_in_20s=max(dense, default=0),
                max_misses=max((len(m["misses"]) for m in silences(rows)), default=0),
                max_gap_s=max(intervals(rows, "visible"), default=None),
                max_valid_gap_s=max(intervals(rows, "valid"), default=None))


def matched_reading(rows):
    """From call 41 to receipt 80. Include quiet edges, omit handoff and closing text."""
    start = next(r for r in rows if 41 in numbers(r["readBatches"]))
    end = next(r for r in rows if 80 in numbers(r["readBatches"]))
    lo, hi = int(start["commitMs"]), int(end["endMs"])
    middle = [r for r in rows if 40 < r["done"] < 80]
    def with_edges(key):
        times = [lo] + [r["at"] for r in middle if r[key]] + [hi]
        gaps = [b - a for a, b in zip(times, times[1:])]
        assert min(gaps) >= 0 and sum(gaps) == hi - lo
        return dict(max_s=max(gaps) / 1000, over_90_s=sum(t > 90_000 for t in gaps))
    return dict(elapsed_s=(hi - lo) / 1000, public=with_edges("visible"), valid=with_edges("valid"))


def totals(run):
    rows = load(run)
    usage = records(run, "usage")
    lead = [u for u in usage if u["role"] == "lead"]
    assert [int(u["mainStep"]) for u in lead] == list(range(1, len(rows) + 1))
    assert sum(u["role"] == "summary" for u in usage) == sum(bool(r["foldEndMs"]) for r in rows)
    rate = {"confirm": 2, "live2": 1}[run]  # Two time slots, same Flash price per unit.
    cost = Decimal(0)
    for u in usage:
        uncached = int(u["inputTokens"]) + int(u["cacheWriteTokens"])
        cached = Decimal(u["cacheReadTokens"]) / 50
        est = (uncached + cached + 4 * int(u["outputTokens"])) * rate / 1_000_000
        assert est == Decimal(u["estCny"])
        cost += est
    scopes = {
        "whole": rows,
        "two_folds": [r for r in rows if int(r["phase"]) >= 2],
        "turn_after_8_messages": [r for r in rows if r["dynamic"] - bool(r["cue"]) >= 8],
        "turn_after_8_requests": [r for r in rows if r["prompts"] - bool(r["ask"]) >= 8],
        "task_after_8_messages": [r for r in rows if r["task_dynamic"] - bool(r["cue"]) >= 8],
        "task_after_8_requests": [r for r in rows if r["task_prompts"] - bool(r["ask"]) >= 8],
        "after_40": [r for r in rows if r["done"] >= 40],
        "initial": [r for r in rows if r["done"] == 0],
        "handoff": [r for r in rows if r["done"] == 40],
        "steady": [r for r in rows if 40 < r["done"] < 80],
        "closing": [r for r in rows if r["done"] == 80],
    }
    result = {k: summarize(v) for k, v in scopes.items()}
    result["turns"] = []
    for t in sorted({r["turn"] for r in rows}, key=int):
        seq = [r for r in rows if r["turn"] == t]
        result["turns"].append(dict(turn=int(t), first=seq[0]["i"], last=seq[-1]["i"],
            messages=sum(bool(r["cue"]) for r in seq), asks=sum(r["prompt"] for r in seq),
            bytes=sum(int(r["bytes"]) for r in seq),
            after_8_requests=summarize([r for r in seq if r["prompts"] - bool(r["ask"]) >= 8])))
    result["reading_with_edges"] = matched_reading(rows)
    result["interim_turn_ends"] = [r["i"] for r in rows[:-1] if r["grade"] == "turnEnd"]
    result["handoff_visible_including_turn_end"] = sum(bool(r["publicMs"]) for r in scopes["handoff"])
    result["actual_update_gaps_over_90_s"] = sum(t > 90 for t in intervals(rows, "visible"))
    # Count prompt-only slices separately. Gaps require consecutive observations.
    short = [r for r in rows if r["prompt"] and int(r["bytes"]) == 18]
    result["18B"] = [len(short), sum(r["visible"] for r in short), sum(r["valid"] for r in short)]
    result["missed_runs"] = list(silences(rows))
    result["recovery"] = [r["i"] for r in rows if r["trigger"] == "recovery"]
    result["quiet_cues"] = [(r["i"], r["cue"]) for r in rows if r["cue"] in QUIET]
    result["folds"] = sum(bool(r["foldEndMs"]) for r in rows)
    result["failed_folds"] = sum(int(r["failedFold"]) for r in rows)
    result["bytes"] = sum(int(r["bytes"]) for r in rows)
    result["peak_bytes"] = max(int(r.get("surfaceBytes", r["liveBytes"])) for r in rows)
    result["peak_input"] = max(sum(int(u[k]) for k in (
        "inputTokens", "cacheReadTokens", "cacheWriteTokens")) for u in lead)
    result["usage_records"] = len(usage)
    result["est_cny"] = str(cost)
    return result


if __name__ == "__main__":
    print(json.dumps({"dev.1": totals("confirm"), "dev.2": totals("live2")}, indent=2))
