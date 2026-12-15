# Changelog

## 1.0.4-rc.3 (unreleased)

- Add a timing preview, a reset action and configurable fallback and cooldown seconds to the bilingual settings page.
- Escalate built-in DSH reminders after N, 2N and 3N silent responses. Preserve custom reminder text.
- Keep the original deadline after a soft nudge. Check a 90-second fallback before the next eligible step and pause reminders for 60 seconds after visible text.
- Extend the development host range through the 0.3 series.

## 1.0.3

- Support DSH 0.3.0-rc.1 alongside the existing 0.2 range. Keep the same prompts, settings and reminder timing.
- Verify completed-turn retention against the installed Web client stylesheet and check that reasoning and tool rows stay folded.

## 1.0.2

- Keep routine work quiet. Ask for one short update only when there is a new result or blocker. Final answers remain unrestricted.
- Set the DSH default to six silent steps for fresh installations. Keep existing step settings and custom prompts. Recognize both earlier stock guidance templates without rewriting user files.

## 1.0.1

- Fix `userText()` in `core/narration.js` to scan backwards and use the last non-empty text block for language detection in multi-block user messages.
- Select the localized `PROGRESS_BOUNDARIES` language from the configured `tailReminder` in `index.js` instead of hardcoding Chinese.
- Guard `ctx.configForms?.get?.('ui-chat')` in `client/settings.js` so the native settings page remains safe if the host omits the `ui-chat` config form.
- Refresh bilingual plugin metadata descriptions (`locale/zh-CN.json`, `locale/en.json`) to reflect completion auto-folding.
- Expand `test/smoke.mjs` coverage for multi-block language detection and localized custom tail boundaries.

## 1.0.0

- Promote rc.4 to the stable channel with the same plugin runtime, prompts, and configuration format.
- Verify the file-backed settings page, silent-step reminders, and completion folding on DSH Web `0.2.1-rc.3` and `0.2.2-rc.5`. The compatibility ledger records the tested scenarios for each host.
- Check Chinese and English progress updates with DeepSeek V4 Pro on three multi-step file tasks, including three consecutive silent steps and recovery from a failed read.

## 1.0.0-rc.4

- Normalize generated client inputs to LF so Windows and Linux builds pass the same packaging check.
- Add a bilingual native plugin settings page with common controls first and prompt/debug controls under Advanced settings. Keep settings.json and guidance.md as the sole source, with hot reload, separate saves, and external-edit conflict protection.
- Add a fixed output boundary to the tail guidance and localized silent-step reminders so progress text stays focused on task actions and results, including after context recovery. Custom guidance and reminder wording remain configurable.

## 1.0.0-rc.3

- Refresh bilingual feature introductions and npm discovery metadata, including homepage and issue links.

## 1.0.0-rc.2

- Default to Standard work details, completion-time folding, and Final answer only through the host's native settings. User profile overrides retain precedence.
- Add an independent `retainProse` setting, defaulting to false for new settings and older settings without an explicit value, with a backup before migration.
- Let enabled Timeline installations own maintenance reminders by default through `coordinateTimeline`.
- Encourage concise updates about findings, phase changes, and blockers alongside the host's task and progress cards.
- Limit optional client styling to collapsed prose visibility, allowing host and third-party headings to retain their typography.

## 1.0.0-rc.1

- Package Stage Prose as a standalone DSH bundle.
- Store settings and prompt text outside the package, with a legacy import command and a backup before schema migration.
- Keep written progress visible when turns fold. Keep reasoning and tool rows folded.
- Add browser contract tests for the 0.2.1-rc.3 and 0.2.2-rc.1 chat markup.
