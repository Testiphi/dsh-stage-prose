# Changelog

## 1.0.8

### Highlights

- **Follow the work from the start.** On longer tasks, Stage Prose encourages the model to explain its first step and share concrete findings as it goes. Related findings can go together without repeating the plan.
- **Keep going after a follow-up.** When you add work mid-task, the plugin looks for fresh results before prompting again. Several quick additions share one early reminder. Requests for silence or a strict output format still take priority.
- **Get an update after a long tool call.** If the model speaks and then spends a long time running tools, the next request can carry a reminder as soon as results come back. The model is also encouraged to return partway through slow batches and resume where it left off.
- Your timing and custom text carry over. The plugin makes no extra model requests.

### 升级说明

- **从开工就能跟上进度。** 长任务开始时，鼓励模型先说准备做什么。查到问题、排除一个方向或遇到阻碍时，用一两句话交代清楚。相近的发现一起说，少重复计划和待办名单。
- **中途补充要求，也能接着报。** 新要求有了实际进展，就有机会早点收到汇报。连续补充几次会合并处理。要求静默或只输出指定格式时，仍按你的要求来。
- **说完就跑长工具，回来也记得报。** 即使上一条刚说过话，工具执行时间够长，拿到结果后的下一次请求也能触发提醒。遇到耗时的批量查询，还会引导模型分段返回，交代发现后接着查。
- 保留原来的提醒间隔和自定义文案，不额外调用模型。

## 1.0.7

### Highlights

- **Share findings before the work is done.** After a stretch of reading files, Stage Prose prompts the model to mention a finding or blocker and keep working without waiting for a reply.
- **Follow up when reminders go unanswered.** With fresh tool results, the next cue can ask about a specific edit or check. On longer tasks, a follow-up can arrive earlier when the cooldown and budget allow.
- **Distinguish handoffs from verification.** When several agents work together, the lead is prompted to credit the agent that ran a check and wait for its own results before claiming independent verification.
- **Reduce repeated details and running tallies.** Built-in guidance encourages grouping related updates and reporting a newly checked fact when a tool has not supplied a total.
- **Keep reminders available after compression.** Stage Prose recognizes more confirmed compression outcomes from `billion-context`. It only reclaims space when DSH confirms removal of the corresponding reminders. The text limit stays the same, with no extra model calls.
- **Keep your preferences.** Existing timing and custom text carry over. Fresh installs still default to six silent steps, a 60-second cooldown and a 90-second fallback.

### 升级说明

- **查到关键线索，就可以先说。** 连续读取文件时，插件会提醒模型先说刚确认的发现或遇到的阻碍，不必等整个阶段结束。说完继续做，不用你回复“继续”。
- **长时间没动静时，提醒更具体。** 如果连续两次提醒都没等到正文，工具又有了新结果，插件会结合刚才的操作，提醒模型说清改了什么、验证了什么。符合条件时，下一次提醒会适当提前。
- **多智能体协作时，说清谁验证了什么。** 子智能体交付了结果，主会话会被提醒区分子任务自测和自己的复验，等复验结果回来再说“我已验证”。
- **相近的进展尽量合起来说。** 提醒模型少重复讲过的计划、数字和例子。工具没给出总数时，优先说刚核实的那一项，避免逐批推算累计值。
- **改进压缩后的提醒恢复。** 更准确地识别 `billion-context` 的压缩结果。只有 DSH 确认旧提醒已移出上下文，才会退回对应额度。提醒文字上限不变，不额外调用模型。
- **升级保留原设置。** 原来设为 3 步，升级后仍是 3 步，自定义文案也会保留。新安装默认连续静默 6 步、汇报后冷却 60 秒、时间兜底 90 秒。

## 1.0.6

### Highlights

- **Keep reminders available on long tasks.** After the first eight cues, timed reminders can continue before normal model requests. Built-in cues get shorter. Stage Prose makes no extra model calls.
- **Reuse space after compaction.** Only confirmed removal of prior reminders by DSH restores their text allowance. A confirmed ACP fold can restore regular timing. The current turn can retain up to 64 dynamic reminders and 2,048 UTF-8 bytes of reminder text.
- **Follow up on a missed cue.** If a short cue goes unanswered and another tool result arrives, the next scheduled reminder can use reclaimed space for a fuller sentence once per silent stretch. Nearby step and time reminders are combined late in the task.
- **Tidy up ACP notices.** Hide standalone `billion-context` compression successes in intermediate replies. Range overlaps remain expandable. Errors and other warnings remain visible. Turn off the ACP display option to see the original text.
- **Localize plugin details.** Installed names, descriptions, component information and short guides are available in Chinese and English. Discover cards still come from the selected market index.
- **Preserve existing preferences.** Upgrades keep custom prompts and timing. Brief settings page remounts preserve unsaved edits. Fresh installs still default to six silent steps, a 60-second cooldown and a 90-second fallback.

### 升级说明

- **长任务到了后半程，也能继续提醒。** 前 8 条提醒用完后，模型如果还在调用工具、迟迟没有交代进展，插件仍可在下一次模型请求前按时间提醒。内置提醒会逐渐缩短，不额外调用模型。
- **压缩后，腾出的空间可以接着用。** 只有 DSH 确认移除了旧提醒，才会退回相应的文字额度。本轮留在上下文里的动态提醒最多 64 条，提醒文字合计仍不超过 2,048 个 UTF-8 字节。
- **漏报时补一句，避免连续催促。** 短提醒后模型仍没说话，工具又返回了新结果，如果压缩腾出的额度足够，下次提醒会换成更完整的一句话。同一段静默最多补强一次。长任务后半程，步数提醒和时间提醒挨得太近时会合并。
- **精简压缩通知。** 默认隐藏任务过程中 `billion-context` 单独发出的普通 ACP 压缩成功通知。遇到压缩区间重叠，会留一条可展开的提示。错误和其他警告照常显示。在「设置 → 阶段输出」里关闭「精简 ACP 压缩通知」即可恢复原文。
- **中文详情更好读。** 在中文 DSH 里，已安装的插件显示中文名称、简介和组件说明。中英文详情页都用一个排查重复请求的例子，展示执行中能看到什么、完成后会收起什么。发现页的卡片名称和简介仍由所选市场目录提供。
- **升级保留原设置。** 从 1.0.5 升级会保留提醒频率和自定义文案。设置页短暂重载时，正在编辑的草稿也会保留。新安装仍默认连续静默 6 步、汇报后冷却 60 秒、时间兜底 90 秒。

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
