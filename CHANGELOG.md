# Changelog

## 1.0.5 · 2026-12-20

### Highlights

- **Report one verified finding.** Built-in guidance asks for a specific observation after read-only work and a checked result or blocker after other operations. With no new evidence, the model can continue silently. Recognized requests for silence, final answers only and common strict formats suppress dynamic reminders for that turn.
- **Limit context growth.** Each turn can add up to eight dynamic messages and 2,048 UTF-8 bytes of reminder text, including a one-time request to resume quiet work. Visible updates reset the silent interval and keep the budget spent. Stage Prose makes no extra model requests.
- **Adjust timing for long batches.** Large PTC batches, slow PTC operations and sustained native tool activity can bring reminders forward. Cooldown uses the first visible prose timestamp when available. A second unanswered strong reminder switches the plugin to timed reminders until prose resumes.
- **Keep compression notices separate.** Standalone `billion-context` success notices in the 0.1.216 and 0.1.219 formats no longer reset progress timing. Timeline coordination now recognizes planning tools in PTC sessions too.

### 升级说明

- 优先汇报一项能核实的新发现、结果或阻碍。证据不足时允许继续操作。识别到静默、只给最终结果或严格格式要求时，本轮暂停动态提醒。
- 每轮动态提醒最多 8 条，提醒文字合计最多 2,048 个 UTF-8 字节。支持按批量工具的实际活动调整提醒时机，单独的压缩成功通知不再触发汇报后的冷却。
- 从 1.0.4 直接升级会保留已有步数、时间设置和自定义文案。新安装默认连续静默 6 步、汇报后冷却 60 秒、时间兜底 90 秒。默认在任务结束后折叠阶段正文。

Existing settings and custom prompts are preserved. Recognized stock guidance is refreshed in memory. Fresh installs default to six silent steps, a 60-second cooldown and a 90-second fallback. Completion folding remains enabled by default.

**Known limit · 已知限制** — Updates depend on the model and the next normal request. Long gaps and inaccurate text remain possible. 模型可能跳过提醒或判断错误，单次模型响应与工具执行期间无法插话。

[Desktop trials and limitations](https://github.com/Testiphi/dsh-stage-prose/blob/v1.0.5/compat/dsh-105-workbuddy.md) · [Development notes](https://github.com/Testiphi/dsh-stage-prose/blob/v1.0.5/compat/dsh-105-development.md)

## 1.0.4

- Add a timing preview, a reset action and configurable fallback and cooldown seconds to the bilingual settings page.
- Escalate built-in DSH reminders after N, 2N and 3N silent responses. Preserve custom reminder text.
- Keep the original deadline after a soft nudge. Check a 90-second fallback before the next eligible step and pause reminders for 60 seconds after visible text.
- Extend the host range through the 0.3 series.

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
