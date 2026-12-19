# 阶段输出 · Stage Prose for DeepSeek Harness

[English](README.md) · [npm](https://www.npmjs.com/package/dsh-stage-prose) · [更新日志](CHANGELOG.md) · [兼容记录](compat/ledger.json)

**阶段输出**让 DeepSeek Harness（DSH）在长任务中用对话正文告诉你刚查到了什么、改动是否生效、哪里还没验证。模型可以在同一条回复里说完进展，再继续调用工具。你无需发送「继续」。

> 例如，旧配置里明确写了 `ttl: 0`，迁移后却变成了默认的 300 秒。

插件使用 DSH 现有的对话界面。任务结束时，进度默认随工具记录一起收起，最终答复保持可见。整个过程不额外请求模型生成摘要。

## 1.0.5 有什么变化

- **只报有依据的新进展。** 默认指导让模型安静开始。需要继续工作时，优先说明一项已核实的结果或阻碍。只读过代码时，说明具体条件下的行为。没有新证据时可以继续操作。
- **控制长任务开销。** 每轮最多追加 8 条动态消息，提醒文字合计不超过 2,048 个 UTF-8 字节。模型汇报后，预算不会重新计算。
- **识别上下文压缩。** 单独出现的 `billion-context` 标准压缩成功通知不再重置静默计数。另有正文时，从实际正文开始计算冷却。
- **尊重单轮要求。** 识别到「只给最终结果」「仅输出合法 JSON」等直接指令时，本轮暂停动态提醒。简单任务可以直接回答。

## 安装或升级

使用对应宿主的 CLI，选择下列一种方式。1.0.4 用户可直接升级，已有的频率和自定义文案会保留。指定版本号可以避免安装器的发布等待策略或缓存让 `@latest` 暂时指向旧版。

### DSH Desktop

先打开一次桌面应用以初始化 profile，再从应用菜单完全退出。请使用**桌面应用自带的 CLI**。可从「管理 dsh 命令…」注册后打开新终端，或调用安装目录下的 `resources/runtime/cli/bin/dsh`（Windows 为 `dsh.cmd`）。通过 npm 安装的独立 DSH CLI 无法管理桌面 profile。

```sh
dsh plugin --profile desktop add dsh-stage-prose@1.0.5 --save-exact
```

重新打开 DSH，在「插件 → 阶段输出」核对版本。若原先通过本地压缩包安装，以上命令会将依赖改为 npm 上的固定版本。

### DSH Web

```sh
dsh plugin --profile web add dsh-stage-prose@1.0.5 --save-exact
```

安装后重启 Web 宿主。插件支持 DSH 0.2.1-rc.3 起的 0.2 系列，以及 0.3.0-rc.1 起的 0.3 系列。具体版本范围见 [package.json](package.json)，已验证的组合见[兼容记录](compat/ledger.json)。

<details>
<summary>使用本地安装包</summary>

在本仓库的 1.0.5 源码根目录运行 `npm pack`。将下方示例换成生成的 `dsh-stage-prose-1.0.5.tgz` 的绝对路径，Windows 可用 `E:/Downloads/dsh-stage-prose-1.0.5.tgz`。

```sh
dsh plugin --profile desktop add "file:/absolute/path/to/dsh-stage-prose-1.0.5.tgz" --save-exact
```

Web 端用对应的 CLI 和 `--profile web`。重启对应宿主，并将安装包保存在固定位置，以便 profile 重装依赖时读取。

</details>

## 调整提醒频率

打开「设置 → 阶段输出」或「插件 → 阶段输出」。在「提醒频率」中修改参数并查看预览。「恢复默认频率」只重置下表前三项，点击「保存设置」后生效。

| 设置 | 新装默认值 | 作用 |
| --- | --- | --- |
| 连续静默步数 `everySteps` | 6 | 可设 1–50。连续多次模型回复没有正文时，在下次正常请求前提醒。一次回复可以调用多个工具。 |
| 时间兜底 `fallbackSeconds` | 90 秒 | 可设 10–900 秒。出现新的静默回复后，时间条件可让提醒提前。 |
| 汇报后冷却 `cooldownSeconds` | 60 秒 | 可设 0–600 秒。冷却优先于时间兜底，设为 0 可关闭冷却。 |
| 保留阶段正文 `retainProse` | 关闭 | 打开后，任务完成并折叠时仍显示阶段正文。 |
| 协同 Timeline `coordinateTimeline` | 开启 | 当前智能体能使用 Timeline 的规划工具时，由 Timeline 负责动态提醒。 |

**为什么有时仍然很久看不到进展？** 插件只能在下一次模型请求发出前提醒。单次长思考、长工具执行和已经开始的最终回答都无法中途插话。模型可能跳过提醒、写得过长或判断错误。插件不会裁剪答复，也无法替模型核实结论。

<details>
<summary>计步、批量工具和冷却规则</summary>

- 连续静默步数达到设定值后，内置提醒逐级加强。连续两次强提醒都没有得到正文时，后续只按时间触发，直到出现正文。自定义提醒保留原文。
- 模型有正文时会重置静默计数。带工具调用的回复优先按宿主记录的首段正文时间计算冷却，缺少可靠时间时使用提交时间。计时从本轮开始、上次正文或最近一次二级以上提醒算起。
- 当 `everySteps` 为 3–6 且使用内置提醒时，累计 6 次成功的 PTC 内部操作、至少 2 次静默回复且本轮还没有正文或提醒，可提前触发。最近一批只浏览目录、文档或数据时，首次提前提醒可以再等一步。
- 首条一级提醒未得到正文，后续又有 PTC 操作时，若累计至少 6 次，最快 15 秒后可提前重试一次。只有 1–5 次时至少等 45 秒。已有正文后，若启用了冷却，距上次正文至少 60 秒、冷却已结束且有新的静默回复，累计 6 次成功的 PTC 操作或 8 次原生工具调用也可提前提醒一次。上述批量规则使用相同的 3–6 步范围。正常步数和时间条件优先。
- PTC 子操作不逐个计为模型回复。原生工具计数排除 PTC 外层的 `run_code`。操作次数只用于选择时机，工具调用成功本身无法证明测试通过。
- 首次受提醒后有正文且仍调用工具时，下一步可提示恢复静默，每轮最多一次。此提示也占用 8 条和 2,048 字节的共同预算。超过剩余预算的消息会跳过。固定指导、工具结果和对话历史另计。

</details>

## 设置、折叠与兼容性

- 「高级设置」可调整主提示词、中英文提醒、尾部指导和诊断日志。主提示词与其他设置分别保存。设置对后续步骤生效，保留正文开关立即更新当前页面。
- 配置文件为 `$DSH_HOME/plugin-data/dsh-stage-prose/settings.json` 和同目录的 `guidance.md`。未指定 `DSH_HOME` 时使用 `~/.dsh`。可以直接编辑文件。页面有草稿时会保留草稿，检测到外部修改会阻止覆盖，请先检查差异再重新读取。
- `enabled` 只控制动态提醒。`debugLog` 默认关闭。可用 `reminderZh`、`reminderEn` 和 `tailReminder` 自定义文案。提醒会作为插件上下文保存在本机会话记录中。插件不把工具参数、路径或结果写入提醒或自身诊断日志。
- 默认使用 DSH 的「标准」工作步骤展示、「完成时」收起和「仅最终回答」。用户在 profile 或 home 中的显式设置优先。手动修改 `retainProse` 后请刷新页面。
- Timeline 协同适用于官方和独立版。原生模式检查规划工具，PTC 模式检查当前会话最近声明的工具绑定。协同时保留阶段输出的固定指导。关闭协同即可保留两套提醒。
- 兼容 `billion-context` 0.1.216 和 0.1.219 的完整 `📦 [ACP] Compressed …` 成功通知。通知照常显示。上下文压缩与任务结束后的界面折叠各自独立。历史组合测试中侧聊面板可以打开，发送链路仍有未通过项，详见兼容记录。

<details>
<summary>迁移旧配置或卸载</summary>

升级时，识别到未经修改的旧版默认主提示词会在内存中采用新文案，原文件保持不变。旧版 schema 0 或 1 的设置先备份再迁移到 schema 2。缺少 `retainProse` 时默认关闭，已有显式值保留。

从 `@local/dsh-stage-prose` 导入时，先完全退出 Desktop 或停止 Web 宿主。使用与应用相同的 `DSH_HOME`，从源码根目录运行以下命令。旧目录须包含 `settings.json` 和 `guidance.md`。

```sh
node scripts/import-legacy.mjs "/absolute/path/to/old/plugin-directory"
```

导入脚本只复制缺失的文件，并在迁移无版本标记的设置前保存 `settings.json.v0.<id>.bak`。核对导入结果后，用对应的 CLI 执行 `dsh plugin --profile desktop remove @local/dsh-stage-prose`，再安装新包。Web 端请换成 `--profile web`。

完全停用时移除 `dsh-stage-prose`。配置文件会保留，供重新安装使用。

</details>

## 验证与开发

在 DSH Desktop 0.3.0-rc.1、WorkBuddy Flash High、PTC 和 `billion-context` 0.1.219 下，使用已有的 3 步设置复测。仓储审查的 76 次请求中出现 1 条有效进展，配置迁移的 129 次请求中出现 4 条。五条进展均有当时的材料支持。仓储仍有约 150 秒静默，迁移终答的一处概述与正确的中途发现矛盾。[查看实测记录和限制](https://github.com/Testiphi/dsh-stage-prose/blob/v1.0.5/compat/dsh-105-workbuddy.md)

```sh
npm ci
npx playwright install chromium
npm test
node test/probe-context.mjs --compaction
npm pack --dry-run
```

修改界面适配器后运行 `npm run build`。如需验证原生设置页，将 `DSH_TEST_CLI` 指向 DSH 的 `bin.js`，将 `STAGE_PROSE_TEST_PACKAGE` 指向本地安装包，再运行 `npm run test:settings-web`。该测试使用临时 home、独立工作区和本地脚本响应。新增宿主兼容范围前，请核实插件加载、设置和含工具调用的完成态折叠，并更新兼容记录。

如果阶段输出让长任务更容易跟进，欢迎在 [GitHub](https://github.com/Testiphi/dsh-stage-prose) 上点个 Star。
