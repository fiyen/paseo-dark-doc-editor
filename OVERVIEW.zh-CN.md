Dark Doc Editor 为 Paseo 提供双模式 Word 与 WPS 文档阅读、审阅批注及 Agent 协同改稿能力。

## 功能概览

- 支持在 Paseo 桌面端、网页端、iOS 与 Android 上并排查看与处理 Word、WPS 与 PowerPoint 文件（`.docx`、`.doc`、`.wps`、`.rtf`、`.odt`、`.pptx`、`.ppt`、`.dps`、`.odp`）。
- 提供两种互补编辑模式，共享同一套标记、差异记录与 Agent 协同管线：
  - **ONLYOFFICE 模式**：嵌入本机部署的 ONLYOFFICE Document Server（社区版），提供完整的 Word/WPS/PPT 版式还原、所见即所得编辑、原生批注与审阅修订，并支持 Agent 改稿后的局部原地更新。
  - **Canvas 审阅与无损改字模式**：无需 Docker，基于本机 LibreOffice 与 Poppler 高保真分页渲染文档与幻灯片，支持划词、框选高亮、编号图钉标记以及直接回写 `.docx` 与 `.pptx` OOXML 的无损局部编辑。
- 在文档旁原生融合 Paseo `AgentChat` 会话面板（支持文本、图片及文件附件），清晰区分改文（`[DarkDoc快改]` / `[DarkDocFastEdit]`）与只读问答（`[DarkDoc提问]` / `[DarkDocAsk]`）两种工作流。
- 内置五语种国际化（`English`、`简体中文`、`繁體中文`、`日本語`、`한국어`），覆盖桌面端、网页端、移动端与内嵌 ONLYOFFICE 工具栏，默认自动跟随 Paseo 语言设置并支持按宿主机手动切换。
- 区分普通审阅批注与 AI 指令批注：仅以 `@ai` 开头的 Word 原生批注自动进入待发队列，普通审阅批注不会误触发改稿；用户手动直接修改默认需显式勾选才会发给 Agent。
- 内置 5 个 Agent 工具（`doc_editor_list`、`doc_editor_read_feedback`、`doc_editor_read_structure`、`doc_editor_patch_paragraphs`、`doc_editor_resolve_notes`），Agent 可在保留段落样式、表格边框、插图与 OMML 数学公式的前提下无损修改文档并自动结单。

## 工作原理

- 插件服务端在守护进程宿主机上启动本地 HTTP 桥接服务（优先绑定端口 `18791`，冲突时自动回退至随机空闲端口），所有会话链接均使用随机令牌隔离。
- 客户端通过并行首胜探测（支持本机、Tailscale 与局域网候选地址及首选主机缓存）快速连接桥接服务，并立即中止不可达地址的探测请求。
- ONLYOFFICE 保存回调具备旧会话防覆盖校验：当磁盘文件已被更新时，延迟到达的旧会话回调会被拦截并将未保存的批注隔离为冲突快照，避免覆盖最新正文。
- Canvas 模式通过 `jszip` 直接解析与局部修补 `.docx` XML，保持原有排版样式与公式结构完整。

## 配置与环境要求

- **版本与系统**：要求 Paseo 守护进程与客户端版本均 `>=0.21.6`，支持 Linux、macOS 和 Windows 宿主机。
- **Canvas 模式（可选，零 Docker）**：需在守护进程宿主机 `PATH` 中提供 LibreOffice（`soffice`）与 Poppler（`pdftoppm`、`pdftotext`）。
- **ONLYOFFICE 模式（可选，桌面端/网页端）**：需在 **设置 > 插件 > Dark Doc Editor** 中配置可访问的 ONLYOFFICE Document Server 地址（默认 `http://127.0.0.1:8088`）。仓库 `scripts/` 目录提供 Linux 下的 Docker 启动与本机/中文字体同步辅助脚本。
- **插件设置项**（按宿主机保存于 **设置 > 插件 > Dark Doc Editor**）：
  - 界面语言（`auto`、`en`、`zh-CN`、`zh-TW`、`ja` 或 `ko`）
  - 默认打开模式（`auto`、`onlyoffice` 或 `canvas`）
  - ONLYOFFICE 服务地址与可选 JWT 密钥
  - ONLYOFFICE 审阅署名（默认为 `Reviewer`）
  - 容器回连宿主机地址覆写（可选）
  - 深色纸张开关、写入前自动备份开关（默认开启）及 Canvas 渲染 DPI（`96`–`220`，默认 `150`）

## 能力边界与数据说明

- **注册能力**：注册文档首页与编辑全屏页面、侧栏顶部入口、Agent 侧边面板（`Doc Editor`）、常见 Word/WPS 文件面板、`/docedit` 斜杠命令、命令中心入口、输入框上方状态胶囊、插件设置页，以及在交互式 Agent 启动时注入 5 个文档工具与极速改稿/问答规则的 `agent.open.before` 钩子。
- **数据读取与流向**：文档读写、自动备份、冲突快照及伴生审阅状态（`.paseo-doc-editor/`）均保存在当前工作区本地目录内。当你主动将选定段落、标记批注、修改差异或聊天附件发送给 Agent，或 Agent 调用 `doc_editor_*` 工具读取与修改文档时，相关文档片段与附件内容会发送至该 Paseo Agent 所配置的模型服务商。桥接流量仅在 Paseo 客户端、守护进程宿主机与本机 ONLYOFFICE 容器（如启用）之间传输。
- **权限与限制**：本插件作为受信任的非沙箱 Paseo 插件运行于守护进程宿主机。无损 XML 局部改字直接支持 `.docx` 与 `.pptx`；`.doc`、`.wps`、`.rtf`、`.odt`、`.ppt`、`.dps`、`.odp` 可通过 Canvas 模式预览、经由 LibreOffice 转换或通过 ONLYOFFICE 编辑。移动端（iOS 与 Android）默认使用 Canvas 分页视图与原生 `AgentChat`，不依赖外部浏览器。`scripts/` 中的字体自动同步提权脚本需由宿主机管理员手动确认执行，插件不会未经授权自动执行提权操作。
