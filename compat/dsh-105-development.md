# Stage Prose 1.0.5 development notes

These notes describe intermediate DSH builds. See the [changelog](../CHANGELOG.md) for the behavior shipped in 1.0.5.

## 1.0.5-dev.22 (unreleased)

- Keep counting silent steps when the only assistant text is a complete ACP compression receipt (with or without the fold timestamp). Preserve the notice and count any accompanying prose from its own first visible delta.
- Keep dev.21 prompts, timing and per-turn limits. Add checks for split receipts, normal checkpoints and quiet turns.

## 1.0.5-dev.21 (unreleased)

- Prioritize a verified check result. When only a summary is available, ask for one concrete example and avoid extrapolating totals or causes.
- Keep the dev.19 scheduler and restore its guidance for observations from code. Continue to recognize unchanged dev.19 and dev.20 templates while preserving custom files.

## 1.0.5-dev.20 (unreleased)

- Ask for one verifiable detail when evidence is incomplete. Allow the model to continue using tools silently when there is no new finding, including after stronger reminders.
- Give Chinese updates space for the relevant condition. Retain the existing schedule, per-turn limits, custom prompts and automatic folding. Recognize an unchanged dev.19 guidance template without rewriting files.
- Add offline controls for missing evidence, partial results and long final requests.

## 1.0.5-dev.19 (unreleased)

- Cover native batches after an update. Eight native calls can open one earlier reminder once cooldown and at least a minute have elapsed. Exclude PTC wrappers and keep the quiet-step, timing and per-turn limits. This does not change the first reminder.
- Exercise native batches at different speeds and the long interval after a report in isolated DSH Web.

## 1.0.5-dev.18 (unreleased)

- Make the one-time Chinese quiet hint explicit about calling only tools until a new reminder or completion. Keep the dev.17 schedule, result cues, English wording and shared budget.

## 1.0.5-dev.17 (unreleased)

- Ask for one observed result and keep the conditions that make it accurate. Preserve the result cue when a check is followed by file reads. Use a sentence as the Chinese target and allow room for the impact.
- Count cooldown from the first visible text when the committed DSH message carries a usable timestamp. Retain the message time as a fallback.
- Allow one earlier retry after a slow PTC operation and an earlier reminder after a long batch once cooldown has elapsed. Keep the per-turn limits and explicit silence controls.
- Recognize the unchanged dev.16 guidance template without rewriting user files.

## 1.0.5-dev.16 (unreleased)

- Give a verified detail more room in all built-in Chinese progress reminders. Aim for about 30 characters, including after read-only steps and at higher reminder levels.
- Keep the dev.15 reporting schedule, quiet continuation, English prompts and custom wording. The revised Chinese reminders use the same number of UTF-8 bytes.

## 1.0.5-dev.15 (unreleased)

- Restore the explicit English language cue and the English output boundary when a turn starts with an English reminder. Keep the dev.14 Chinese wording, timing and shared budget.

## 1.0.5-dev.14 (unreleased)

- Request one new, verifiable detail. A first reminder after read-only operations asks for observed behavior and avoids unsupported test claims.
- Allow one more step after a PTC batch limited to browsing documents or data. After an unanswered first reminder, a further large batch can advance the second reminder once.
- Resume quiet work after the first prompted update that accompanies tools. Keep the shared per-turn limits and the output boundary in the DSH tail.
- Recognize the original dev.13 guidance without rewriting the file. Preserve custom text, user timing, Timeline coordination and completion folding.

## 1.0.5-dev.13 (unreleased)

- Ask for one verified finding before further tool use. Respect direct requests for silence and common output-only formats across text blocks.
- Let the first built-in reminder account for large PTC batches. Recognize Timeline planning tools inside PTC sessions.
- After repeated prose during cooldown, ask once per turn to resume quiet work. Limit all dynamic messages together to eight and 2,048 UTF-8 bytes per turn.
- Refresh recognized stock guidance in memory. Preserve custom wording, existing timing settings and the original files.
