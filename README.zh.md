# 阶段输出 · Stage Prose for DeepSeek Harness

[English](README.md) · [更新日志](CHANGELOG.md) · [兼容记录](compat/ledger.json)

**DSH 进度播报插件 · 长任务有新结果或阻碍时简短汇报，完成后自动折叠过程、只留干净结果。**

**Stage Prose（阶段输出）** 是一款专为长链路、多步骤任务设计的进度播报与界面整理插件。模型连续多步调用工具、没有输出正文时，插件会通过私有上下文提醒它用一句话交代进展，**边干边说，无需你反复追问**。任务完成后，阶段正文自动与思考过程、工具调用行一起折叠，让最终回答保持清爽可读。

> ⭐ 如果这个插件让你的长任务体验更顺手，欢迎点个 **Star** 支持一下！你的 Star 是持续更新插件、跟进 DSH 新版本的最大动力。

**1.0.5** 让进度播报更贴合实际工作节奏。模型批量调用工具时，插件会根据执行进度适时提前提醒，优先让模型说清刚查到的新发现、已完成的改动或遇到的阻碍。当你指定「只给最终结果」或「只输出 JSON」时，插件会暂停这一轮的进度提醒。

### 核心特性

- **静默多步后自动提醒（1–50 步可调）**　默认连续 6 步无正文时触发提醒（`everySteps`），长任务还有 90 秒的时间兜底。模型给出进展后，默认进入 60 秒冷却期。
- **执行中实时可见，完成后自动折叠**　任务进行时清晰展示每阶段在做什么，回合结束自动与思考、工具行一同收起，只保留最终回答。如需保留过程正文，开启 `retainProse: true` 即可。
- **免重启深度自定义**　支持随时编辑 `guidance.md` 与 `settings.json`（含 `reminderZh`、`reminderEn`、`tailReminder`），按需读取、无需重启，轻松定制汇报风格与语气。
- **与 Timeline 和上下文压缩协同**　默认开启 `coordinateTimeline`，在普通模式和 PTC 模式下与 Timeline 分工。收到 `billion-context` 单独发出的压缩成功通知后，插件会接着原来的步数计数。

### 按需求找插件

#### 有没有能每几轮操作输出一次进度，让我知道模型在干什么的 DSH 插件？

有，**Stage Prose（阶段输出，`dsh-stage-prose`）** 就是面向这类需求的 DSH 进度播报插件。比如排查订单重复发货时，模型可以先告诉你「同一笔订单重试时生成了两个发货单号」，然后继续定位问题。

#### 模型一直调用工具不说话，怎么让它中途汇报？

在「设置 → 阶段输出」里调整 `everySteps`。默认连续 `6` 步没有正文时，在下一次模型请求中加入进度提醒。一步可以包含多次工具调用，有了正文就重新计数。批量操作较多时，插件也会结合执行时间和工具活动提前提醒。

#### 能不能边干边说，不用我反复追问或回复“继续”？

可以。阶段输出把提醒放进原有的模型请求里，模型说完进展就能接着调用工具。每轮动态提醒最多 8 条，提醒文字合计不超过 2,048 个 UTF-8 字节，无需额外调用模型生成摘要。

#### 有没有类似 Codex 的实时进度播报体验？

阶段输出提供 Codex 风格的简短阶段说明，让 DSH 模型在工具操作之间交代新发现、阶段变化和受阻原因。可以通过 `guidance.md` 与中英文提醒文案调整语气、内容和播报节奏。

#### 任务完成后，过程消息会自动折叠吗？

默认在回合完成时，将阶段正文与思考、工具调用一起收起，保留最终回答。需要完成后继续展示阶段正文时，可设置 `retainProse: true`。

### 安装

1.0.5 支持 DSH 0.2 系列（从 0.2.1-rc.3 起）和 0.3 系列（从 0.3.0-rc.1 起）。安装和升级使用相同的命令。

**Web 端通过 npm 安装。** 运行以下命令将正式版装到 Web profile，然后重启 Web 宿主。

```sh
dsh plugin --profile web add dsh-stage-prose@1.0.5 --save-exact
```

**桌面端通过 npm 安装。** 先启动一次 DeepSeek Harness Desktop 以初始化 profile，再从应用菜单彻底退出。使用应用附带的 CLI，可以通过应用菜单的「管理 dsh 命令…」注册后打开新终端，也可以直接调用安装目录中的 `resources/runtime/cli/bin/dsh`（Windows 为 `dsh.cmd`）。

```sh
dsh plugin --profile desktop add dsh-stage-prose@1.0.5 --save-exact
```

安装后重新打开桌面应用。

**通过 tarball 安装。**

在源码仓库中运行 `npm pack` 生成 `dsh-stage-prose-1.0.5.tgz`。请将命令中的示例替换为 tarball 的绝对路径。Windows 路径可写成 `E:/Downloads/dsh-stage-prose-1.0.5.tgz`。

```sh
dsh plugin --profile desktop add "file:/absolute/path/to/dsh-stage-prose-1.0.5.tgz" --save-exact
```

请把 tarball 保存在固定路径，供 profile 按已保存的依赖重新安装时使用。

Web 端也可通过 tarball 安装。使用 Web CLI，将 tarball 安装命令中的 `--profile desktop` 换为 `--profile web`，安装后重启 Web 宿主。

### 配置与升级

从旧版直接升级到 1.0.5，已设的提醒频率和自定义文案都会保留。使用原厂主提示词的用户会自动用上新版文案，磁盘上的原文件保持不变。

**原生设置页。** 在 DSH 中打开「设置 → 阶段输出」或「插件 → 阶段输出」。在「提醒频率」调整连续静默步数、时间兜底（10–900 秒，默认 90 秒）和汇报后冷却（0–600 秒，默认 60 秒）。预览会随输入更新。「恢复默认频率」仅重置这三项，点击「保存设置」后生效。冷却期内不会触发时间兜底。展开「高级设置」可修改主提示词、中英文提醒、尾部指导和调试日志。设置与主提示词分别保存。

页面直接读写下述 `settings.json` 与 `guidance.md`，不另存一套配置。保存后，后续模型步骤按新配置执行。正文保留开关立即应用到当前页面。手动编辑文件后，页面无未保存修改时会定期重新读取。有草稿时保留草稿，若文件已被外部修改则拒绝覆盖，需先「重新读取」。

插件默认将原生「工作步骤展示」设为「标准」、收起时机设为「完成时」、收起后的回复设为「仅最终回答」。任务中显示阶段正文，回合完成后与工具行一起折叠。DSH profile 或 home 设置中的显式用户配置优先于插件默认值。

`retainProse` 单独控制浏览器样式，默认 `false`。设为 `true` 后，完成并收起时阶段正文仍会保留。手动修改后刷新页面生效。通过设置页保存时立即更新当前页面。schema 0 或 1 的旧设置会先备份，再迁移到 schema 2。缺少正文开关时设置 `retainProse: false`，已有显式开关值和自定义设置予以保留。

`coordinateTimeline` 默认 `true`。检测到已启用的官方或独立版 Timeline 加载项，且当前智能体能使用它的规划工具时，由 Timeline 负责维护提醒，阶段输出保留固定的进度播报指导。设为 `false` 可同时使用两套提醒。

Timeline 未安装或已停用时，阶段输出按自己的 `everySteps` 阈值独立提醒。

配置放在 `$DSH_HOME/plugin-data/dsh-stage-prose/`，没有设置 `DSH_HOME` 时用 `~/.dsh`。编辑 `guidance.md` 可调整主提示；在 `settings.json` 中，`enabled` 只控制静默提醒，`everySteps` 默认 6（允许 1–50），`debugLog` 默认关闭。也可设置 `tailReminder`、`reminderZh` 和 `reminderEn`。配置改动无需重启，提醒会作为插件上下文写入本机会话记录。

从 `@local/dsh-stage-prose` 升级时，先彻底退出桌面应用或停止 Web 宿主。在终端中使用与应用相同的 `DSH_HOME`。如果应用使用默认的 `~/.dsh`，可以不设置该变量。导入脚本在源码仓库中，旧插件目录必须同时包含 `settings.json` 和 `guidance.md`。在源码仓库中运行以下命令。

```sh
node scripts/import-legacy.mjs "/absolute/path/to/old/plugin-directory"
```

脚本会打印 `plugin-data/dsh-stage-prose/` 下的目标路径，并只复制缺失的文件。迁移未标注版本的设置前，会在同一目录保存 `settings.json.v0.<id>.bak`。

检查导入结果后，用桌面附带的 CLI 运行 `dsh plugin --profile desktop remove @local/dsh-stage-prose` 移除旧包。Web 端使用 `--profile web`。将新版插件安装到同一个 profile，再重新打开应用。卸载新包会保留这些用户文件，供重装时使用。
