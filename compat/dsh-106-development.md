# 阶段输出 1.0.6-dev.0 本地验证

2026-12-20。基线为 v1.0.5（6812020）。本次没有修改真实 Desktop 安装、接入付费模型、提交上游目录或发布候选包。README 的安装命令仍以可用的 1.0.5 为准。

## 用户看到的文字从哪里来

| 位置 | 来源 | 验证情况 |
| --- | --- | --- |
| 已安装列表、组合包、包含的组件 | dsh-app-boot 的 readPluginMeta 通过 exports 解析 locale/en.json，再枚举同目录语言文件。管理页分别解析包和组件的 meta.title、meta.description | 两个隔离 Web 版本的中英文卡片、详情、组件均通过。设置区沿用客户端 locale.active |
| 已安装详情正文 | dsh-plugin-manager 从安装目录调用 dsh-plugin-detail 的 readPackageDocument | zh、zh-CN、zh-Hans-CN 选择 docs/DETAIL.zh.md，en、en-US、fr 选择 docs/DETAIL.en.md，origin 均为 locale |
| 添加插件时的包检查 | dsh-plugin-manager 的 inspectionOf 直接读 manifest 的 name 和 description | 包名保持 npm 标识，简介改为中英双语。未替换宿主文字 |
| 原生发现页卡片 | 当前所选 format-1 索引的 title、description、metadata.keywords 等 | 本地索引从已安装包元数据构造，单独检查中英文、作者与搜索。另见下方真实目录对照 |
| 原生发现页正文 | dsh-plugin-market 的 readEntryDetail 按索引版本读取公共 npm CDN 文件或指定 Git 提交，复用相同的 Markdown 选择器 | 控制组用中文索引卡片指向公共 1.0.5，中文界面仍显示英文 README。未发布候选无法从公共 CDN 验证 |
| 第三方 dshmarket | [安装弹窗](https://github.com/dsh-market/dsh-market/blob/HEAD/src/client/MarketDialogs.tsx) 使用目录简介，缺少对应语言才回退英文。[截图组件](https://github.com/dsh-market/dsh-market/blob/HEAD/src/client/MarketImages.tsx) 优先目录配图，其次读取仓库 README | 只核源码和公开目录，未安装第三方市场。不能假设它读取 meta.detail |

语言选择按地区、语言前缀、英文依次回退。zh 不会反向推断 zh-CN。保留 zh-CN，补齐 zh 并测试两份完全一致。meta.detail 为包根相对路径，声明文件缺失会报错。GitHub 中英文 README 仍可互相切换。

## 发现页对照

[DSH 用户指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/plugin-market.zh.md)说明了自定义索引。[参考生成器](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/plugin-market-generator/README.zh.md)能从最高列出版本提取多语言元数据和 npm 关键词，但各目录可以自行决定字段。

本次取样的 [dsh-plugin-catalog 固定版本](https://cdn.jsdelivr.net/npm/dsh-plugin-catalog@2026.1219.37753/index.json) 与 [dshmarket 镜像](https://dshmarket.com/index.json) 都列出 1.0.4，标题为 Testiphi/dsh-stage-prose，关键词为空。与 npm latest 1.0.5 有差距。时间和缓存会影响读数。没有读取用户实际订阅源。

在 rc.2 隔离发现页仅载入上述快照中本插件的一条记录，声明 ui 分类。保留版本、作者字段缺省状态、包名、标题和空关键词，只对照 [上游原简介](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/HEAD/data/plugins/Testiphi__dsh-stage-prose.yml) 与 [本地修改稿](../docs/Testiphi__dsh-stage-prose.yml)。每次先搜不存在的字符串，等卡片消失再测目标词。

| 查询 | 原条目 | 修改稿 |
| --- | --- | --- |
| 阶段输出、进度汇报 | 均未命中 | 均命中 |
| 自动折叠、Codex、dsh-stage-prose | 均命中 | 均命中 |

两组点开都显示 1.0.4 英文正文。这说明更新简介可以改善匹配，正文还需索引切到带本地化详情的新版本。单条对照不衡量全库排名。

rc.2 搜索对中文拆相邻字对，跨语言索引名称、标题、关键词、描述、作者和分类标签，多个词按 AND 组合。相关性模式中名称和标题权重 3，关键词 2。索引顺序、发布时间和来源自定义排序另算。README 不在这条搜索路径内。dsh-plugin-recommendations 的官方推荐仅面向随附的可选官方插件与官方连接器。没有用关键词争取官方推荐的依据。

## 提醒时序

两轮仓储审查都出现过冷却结束后 4–5 秒内用完两次强提醒，随后进入长时间等待。候选沿用批量提醒已有的 15 秒间隔，只作用于有过正文、启用冷却、内置文案、连续静默阈值为 3–6 步时第二次三级提醒。到达用户设置的时间兜底仍优先。没有额外请求、定时器或工具结果采集。

[固定历史时序](../test/fixtures/workbuddy-fold-timing.json) 中保留原 1.0.5 预期，按相同的正文出现时刻、压缩与工具活动回放。

- 仓储第 35 次请求仍在 68.2 秒，第二次强提醒从第 38 次的 72.9 秒移至第 43 次的 84.2 秒。共 3 条进度提醒和 1 条恢复静默提示，642 字节。
- 迁移仍在第 4、43、80、127 次请求提醒，另有 1 条恢复静默提示，795 字节。
- 回放固定了历史正文，不能证明模型响应率提高或静默时长下降。若任务在等待期间结束，可能少一次提醒，之后的时间兜底也可能相应后移。后续真实测试需分开统计提醒、当步正文、可核实的新事实、最长空档和终答一致性。

## 复核

在独立工作树运行 npm test、node scripts/build.mjs --check、node test/probe-context.mjs --compaction、npm pack --dry-run 和 npm pack。Node 24.15.0 下 smoke 和 65 项测试通过。500 步及压缩用例最多 8 条、1,638 UTF-8 字节，静默要求组为零。这里仅统计动态提醒文本。旧原厂模板运行时替换、自定义内容和磁盘原文保护测试通过。

设置 DSH_TEST_CLI 指向隔离的 bin.js，STAGE_PROSE_TEST_PACKAGE 指向候选 tgz。执行 npm run test:detail-web。脚本自行创建临时 DSH_HOME、profile 和工作区。默认用本地目录项检查发现页标题和简介，私有回环源没有线上包正文。可设 STAGE_DETAIL_CONTROL=1 额外读取公共 1.0.5 的英文正文作对照。不要把测试源当作可安装的公共索引分发。

设置页与对话回归用 npm run test:settings-web 的本地脚本回复。rc.1 验证时间兜底、Timeline 协同，rc.2 验证 Messages 压缩回执和原生批量调用。部分跑次早于最后的展示文案调整，运行时代码相同。新截图来自 rc.2 同轮脚本演示，阈值设为 3，先读取配置、默认值和加载逻辑，再显示进展并继续读取请求与测试文件。截图没有用于评价真实模型。仓库预览为本地 Markdown 渲染，并非线上 GitHub 页面。
