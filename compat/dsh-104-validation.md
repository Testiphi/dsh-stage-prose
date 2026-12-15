# DSH 1.0.4 candidate validation, 2026-12-15

## Desktop baseline

DSH 0.3.0-rc.1, Stage Prose 1.0.4-dev.0 (d70573c), Flash 1214 High, PTC mode, everySteps 3. The model worked in a standalone source copy. Only committed assistant text before the final response counts as progress. Times are rounded seconds from turn start. Tool dispatches may be batched within a model step.

| Task | Steps | Tool dispatches | Reminder steps | Progress |
| --- | ---: | ---: | --- | --- |
| Sequential audit | 108 | 105 reads | 4, 7, 96 | 20 characters at 6 s, 34 at 67 s |
| Implement configurable timing across runtime, settings and tests | 23 | 49 | 4, 7, 10, 13, 16 | 29 characters at 147 s |
| Diagnose a failing deadline test in the same conversation | 8 | 14 | 4, 7 | None before final at 71 s |

The development turn reached the time trigger at 114 s on step 10. Its first visible update came at step 16. The follow-up restarted at level one. Both turns included context compression. The prototype passed smoke, build and 25 local tests after the fix. Its configurable settings are outside this release.

The results show a real missed update and a late first report. The host can only inject at eligible step boundaries. It cannot force the model to write or interrupt long reasoning. These samples do not establish a response rate for other tasks.

## Candidate scope

The candidate keeps the original timer running through level one. Previously a soft prompt at 89 seconds could defer the explicit checkpoint until 179 seconds. The candidate has no new Desktop installation. The timer correction is checked with simulated clocks and a scripted Web stream. It does not explain all cases of model silence.

Package SHA-256
DA322D85AEAF1B6E3D1DC0E302F481B2D0545F5D38B3B90BF429DC4C85065948

The 1.0.4-rc.2 tarball passed the normal isolated Web suite on 0.2.2-rc.5, 0.3.0-rc.1 and 0.3.0-rc.2. Each run checked migration, settings, access control, injected guidance, two nudges, five retained tool results, live progress and completed-turn folding with zero page errors.

With STAGE_TEST_SLOW=1 on 0.3.0-rc.2, two 46-second local streams straddled the first nudge. Step 3 received level one after two silent responses. Step 4 received level two by time after three silent responses, before the next step threshold. The scenario completed with exactly two reminders and six requests.

## 1.0.4-rc.3 timing editor

The final tarball (SHA-256 4A301FE67038CCF0A03A1129427BB10E8C5850E47D69ED95B40232654A213D17) passed isolated Web tests on 0.2.2-rc.5, 0.3.0-rc.1 and 0.3.0-rc.2. The suite opened the Settings section and the plugin editor, verified migration with a seven-step interval, preview and reset, out-of-range cooldown rejection, and persistence of a 75-second fallback and 35-second cooldown. All 26 offline tests passed. The slow-stream test also passed on 0.3.0-rc.2 before adding the second navigation entry.

## 1.0.4 release tarball, 2026-12-15

Desktop 0.3.0-rc.1 loaded the local release tarball. Changing the threshold from 3 to 4 in Settings appeared in Plugins. Restoring 3 produced the 3/6/9 preview and persisted to disk. Custom guidance was unchanged. Flash 1214 High read all 18 linked records in order. Reminders at steps 4 and 7 yielded one visible update at step 7, folded on completion. The final response at step 19 identified all three holds and the correct maximum. The same tarball passed the isolated Web slow-stream regression on 0.3.0-rc.2.

SHA-256 51B5E4B9665CA2035B84E3AA8BC01321C96ADB3A6C3CB3320180B5660E271FC0
