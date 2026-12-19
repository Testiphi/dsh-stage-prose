# 阶段输出 · Stage Prose for DeepSeek Harness

[English](README.md)

**DSH 阶段进度汇报插件 · 模型连续调用工具时简短交代新进展或阻碍，完成后自动折叠过程、只留最终回答。**

**Stage Prose（阶段输出）** 专为长链路、多步骤任务设计。模型连续调用工具时，可以在原生对话里简短交代刚查到什么、做完了什么或卡在哪里——说完接着干活，不打断执行流，用户也无需中途追问或回复“继续”。任务结束后，这些阶段正文默认随思考过程和工具记录一起折叠，只留下清爽的最终回答。

> ⭐ 如果这个插件让你的长任务体验更顺手，欢迎点个 **Star** 支持一下！你的 Star 是持续跟进 DSH 新版本适配与维护的最大动力。

### 核心特性

- **有依据才汇报，按需静默避让**：优先汇报刚确认的新发现、结果或阻碍，简单任务直接回答。识别到静默、只给最终结果或只输出 JSON 等要求时，本轮自动暂停动态提醒。
- **步数与时间结合的轻量提醒**：默认连续 6 步没有正文时（`everySteps`，1–50 可调），在下次正常模型请求前发出提醒；一次模型回复可能调用多个工具。汇报后默认冷却 60 秒，时间兜底默认 90 秒，批量工具操作时可提前提醒。每轮动态提醒最多 8 条、文字合计最多 2,048 个 UTF-8 字节，不额外请求模型生成摘要。
- **执行中实时可见，完成后自动折叠**：任务进行时清晰展示阶段说明，回合结束后默认与思考、工具记录一起收起，只留最终回答。需要保留过程正文时，开启 `retainProse: true` 即可。
- **原生设置与免重启定制**：支持在 DSH 原生设置页或本地文件（`settings.json` 与 `guidance.md`）随时调整频率、主提示词及中英文提醒文案（`reminderZh`、`reminderEn`、`tailReminder`），按需读取、无需重启。
- **生态协同**：默认开启 `coordinateTimeline`，与已启用且对当前智能体提供规划工具的 Timeline 分工协作；支持 PTC 批量工具；`billion-context` 单独发出的压缩成功通知不会重置静默计数。

### 按需求找插件

#### 有没有能每几轮操作输出一次进度，让我知道模型在干什么的 DSH 插件？

有，**Stage Prose（阶段输出，`dsh-stage-prose`）** 就是面向这类需求的 DSH 插件。在长任务执行中，它会适时提醒模型简短交代刚查到的信息、已完成的工作或遇到的阻碍，让你在最终结果出来前跟上进展；简单任务则直接回答。

#### 模型一直调用工具不说话，怎么让它中途汇报？

通过 `everySteps` 设置连续静默步数，默认连续 `6` 步没有正文时（可调 `1–50`），在下次正常模型请求前加入提醒；一次模型回复可能调用多个工具，批量工具操作时可提前提醒。此外还提供默认 `90` 秒的时间兜底和汇报后 `60` 秒冷却，仅在正常模型请求前介入，不额外发起请求；模型输出正文后会重置静默计数。

#### 能不能边干边说，不用我反复追问或回复“继续”？

可以。阶段输出通过插件上下文将提醒送入原有执行流，模型简短说明后会继续执行后续步骤，用户无需发送“现在做到哪了”或“继续”，也无需另开对话查询进度。

#### 有没有类似 Codex 的实时进度播报体验？

阶段输出提供类似 Codex 的简短阶段说明，让 DSH 模型在工具操作之间交代新发现、阶段结果或受阻原因。可以通过 `guidance.md` 与中英文提醒文案调整语气、内容和播报节奏。

#### 只要最终结果或纯 JSON 时，会被阶段汇报干扰吗？

识别到静默、只给最终结果或只输出 JSON 等要求时，本轮会暂停动态提醒，避免额外催促汇报。

#### 任务完成后，过程消息会自动折叠吗？

默认在回合完成时，将阶段正文与思考、工具调用一起收起，只保留最终回答。需要完成后继续展示阶段正文时，可设置 `retainProse: true`。

### 安装

**桌面端（应用自带 CLI）。** 先启动一次 DeepSeek Harness Desktop 以初始化 profile，再从应用菜单彻底退出。使用应用自带的 CLI：可以通过应用菜单的「管理 dsh 命令…」注册后打开新终端，也可以直接调用安装目录中的 `resources/runtime/cli/bin/dsh`（Windows 为 `dsh.cmd`）。通过 npm 安装的 DSH CLI 无法管理桌面 profile。

```sh
dsh plugin --profile desktop add dsh-stage-prose@1.0.5 --save-exact
```

安装后重新打开桌面应用。

**Web 端（Web CLI）。** 使用 Web CLI 将插件装到 Web profile，安装后重启 Web 宿主。

```sh
dsh plugin --profile web add dsh-stage-prose@1.0.5 --save-exact
```

以上命令固定安装 1.0.5。使用 `@latest` 时，安装器的发布等待策略和元数据缓存可能使其暂时选到较早的版本。

**本地安装包（tarball）。** 在源码仓库中运行 `npm pack` 生成 `dsh-stage-prose-1.0.5.tgz`。请将命令中的路径替换为 tarball 的绝对路径（Windows 路径可写成 `E:/Downloads/dsh-stage-prose-1.0.5.tgz`）。桌面端同样需先彻底退出应用，并使用应用自带的 CLI 执行：

```sh
dsh plugin --profile desktop add "file:/absolute/path/to/dsh-stage-prose-1.0.5.tgz" --save-exact
```

安装后重新打开桌面应用，并把 tarball 保存在固定路径，供 profile 按已保存的依赖重新安装时使用。Web 端使用 Web CLI，将命令中的 `--profile desktop` 换为 `--profile web`，安装后重启 Web 宿主。

### 配置与升级

升级到 1.0.5 会保留原有的提醒频率和自定义文案。未修改过的原厂主提示词在运行时按新版文案生效，磁盘原文件保持不变；自定义文案继续生效。

**原生设置页：** 在 DSH 中打开「设置 → 阶段输出」或「插件 → 阶段输出」。常规区包含静默提醒、完成后正文保留、Timeline 协同以及「提醒频率」——可调整连续静默步数（1–50，默认 6）、时间兜底（10–900 秒，默认 90）和汇报后冷却（0–600 秒，默认 60）。预览会随输入更新，冷却期内不会触发时间兜底。「恢复默认频率」仅重置这三项，点击「保存设置」后生效。展开「高级设置」可修改主提示词、中英文提醒、尾部指导和调试日志。设置与主提示词分别保存。

页面直接读写下述 `settings.json` 与 `guidance.md`，不另存一套配置。保存后，后续模型步骤按新配置执行；正文保留开关立即应用到当前页面。仍可手动编辑文件：页面无未保存修改时会定期重新读取；有草稿时保留草稿，若文件已被外部修改则拒绝覆盖，需先「重新读取」。

配置放在 `$DSH_HOME/plugin-data/dsh-stage-prose/`，没有设置 `DSH_HOME` 时用 `~/.dsh`。编辑 `guidance.md` 可调整主提示；在 `settings.json` 中，`enabled` 只控制静默提醒，`everySteps` 默认 6（允许 1–50），`debugLog` 默认关闭，也可设置 `tailReminder`、`reminderZh` 和 `reminderEn`。配置改动无需重启，提醒会作为插件上下文写入本机会话记录。

插件默认将原生「工作步骤展示」设为「标准」、收起时机设为「完成时」、收起后的回复设为「仅最终回答」。任务中显示阶段正文，回合完成后与工具行一起折叠。DSH profile 或 home 设置中的显式用户配置优先于插件默认值。

`retainProse` 单独控制浏览器样式，默认 `false`。设为 `true` 后，完成并收起时阶段正文仍会保留。手动修改后刷新页面生效；通过设置页保存时立即更新当前页面。schema 0 或 1 的旧设置会先备份，再迁移到 schema 2；缺少正文开关时设置 `retainProse: false`，已有显式开关值和自定义设置予以保留。

`coordinateTimeline` 默认 `true`。检测到已启用的官方或独立版 Timeline 加载项，且当前智能体能使用它的规划工具时，由 Timeline 负责维护提醒，阶段输出保留固定的进度播报指导；设为 `false` 可同时使用两套提醒。Timeline 未安装或已停用时，阶段输出按自身设置独立提醒。插件同时支持 PTC 批量工具，且 `billion-context` 单独发出的压缩成功通知不会重置静默计数。

从 `@local/dsh-stage-prose` 升级时，先彻底退出桌面应用或停止 Web 宿主。在终端中使用与应用相同的 `DSH_HOME`（若应用使用默认的 `~/.dsh`，可不设置该变量）。导入脚本在源码仓库中，旧插件目录必须同时包含 `settings.json` 和 `guidance.md`。从源码仓库运行：

```sh
node scripts/import-legacy.mjs "/absolute/path/to/old/plugin-directory"
```

脚本会打印 `plugin-data/dsh-stage-prose/` 下的目标路径，并只复制缺失的文件。迁移未标注版本的设置前，会在同一目录保存 `settings.json.v0.<id>.bak`。

检查导入结果后，桌面端用应用自带的 CLI 运行 `dsh plugin --profile desktop remove @local/dsh-stage-prose` 移除旧包，Web 端用 Web CLI 将 `--profile desktop` 换为 `--profile web`。随后将 1.0.5 安装到同一个 profile，再重新打开桌面应用或重启 Web 宿主。

如需卸载，桌面端使用应用自带的 CLI 运行 `dsh plugin --profile desktop remove dsh-stage-prose`（Web 端使用 Web CLI 并指定 `--profile web`），再重新打开应用或重启宿主。卸载会保留 `plugin-data/dsh-stage-prose/` 下的用户文件，供重装时使用。
