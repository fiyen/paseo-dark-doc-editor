# <img src="assets/icon.png" width="44" height="44" alt=""> Dark Doc Editor 2.1 for Paseo

[English guide](GUIDE.md) · [中文使用指南](GUIDE.zh-CN.md) · [Release notes / 更新说明](CHANGELOG.md) · [Install / 安装](#install)

Review Word, WPS, PowerPoint, HTML and images beside a [Paseo](https://paseo.sh) conversation. Select text or draw around several areas, check the evidence, then ask a question, request a revision or save a note.

在 Paseo 会话旁打开文档、演示、网页或图片。可以把图表与结论一起框给助手核对，选中一句话定向改稿，也可以边读边标记，最后一次提交。

![Dark Doc Editor 2.0 showing two selected areas and separate review notes](assets/slide-review.png)

## New in 2.1 / 本版更新

- **Present and review.** Start from the current slide in a compatible desktop ONLYOFFICE editor. Right-drag to capture a visible animation step. 在「放映」中单击推进动画，右键拖动框选当前画面。
- **Find and download files.** Filter by purpose, request automatic labels from the selected chat, or mark a file yourself. 在「切换文档」中按用途筛选，点文件旁的箭头下载已保存的原件。人工标记优先。
- **Keep review context.** Desktop notes can include attachments. The editor remembers your chosen recipient per workspace. 存为标记时可保留附件。切换 Paseo 会话不会改变手动选定的文档会话。

## Try it in a minute / 一分钟上手

1. Open a workspace file with **Doc Editor** or enter `/docedit docs/deck.pptx` in a conversation. 也可以从侧栏进入「文档编辑」，按类型筛选文件。
2. In **Review**, right-drag over a chart. Hold Ctrl or ⌘ and drag over its conclusion. 在手机上按住约一秒再拖动，点「加选」后直接画下一处。
3. Choose **Ask** to check the figures. Choose **Revise** to change only the conclusion. Check the recipient, then send. 「提问」用于讨论，「修改」用于改稿。只想先记下来时，点「存为标记」。
4. Inspect the updated file and compare versions when available. 清除当前选区后可批量发送待办。插件标记和 Word 原生批注独立保存。

See the [complete walkthrough](GUIDE.md) or [中文图解](GUIDE.zh-CN.md) for selection gestures, linked regions, speaker notes, review and recovery.

## Screenshots / 界面预览

Desktop screenshots show Paseo 0.22.4 with sample files, a demo conversation and sample notes. The mobile view simulates landscape selection with the plugin’s reader and selection controls. The campsite image is AI-generated.

| Ask about a live HTML chart | Select a region of an image |
| --- | --- |
| [![Thursday and Friday selected in a weekly energy report](assets/web-question.png)](assets/web-question.png) | [![A backpack selected separately from the saved tent and lake notes](assets/image-region.png)](assets/image-region.png) |
| **Revise one Word paragraph** | **Add a second selection on mobile · simulation** |
| [![Select the goal of a bird count for revision](assets/paragraph-revision.png)](assets/paragraph-revision.png) | [![The first area remains visible while adjusting the second](assets/mobile-selection.png)](assets/mobile-selection.png) |

[Edit in ONLYOFFICE](assets/onlyoffice-edit.png) · [查看中文版编辑界面](assets/onlyoffice-edit.zh-CN.png)

[Three steps to ask about a chart](assets/quick-start.png) · [三步学会框选提问](assets/quick-start.zh-CN.png)

<details>
<summary>展开查看中文版操作图</summary>

桌面截图来自 Paseo 0.22.4，使用演示文件、示例会话和标记。横屏图用插件的移动阅读器和选区工具栏模拟，营地图片由 AI 生成。

![在 PPT 中同时框选滨河区数据和增幅结论](assets/slide-review.zh-CN.png)

| 在 HTML 实时预览中框选数据并提问 | 框选图片中需要修改的背包 |
| --- | --- |
| [![对比周四和周五的用电量](assets/web-question.zh-CN.png)](assets/web-question.zh-CN.png) | [![蓝框选中背包，带编号的框是独立标记](assets/image-region.zh-CN.png)](assets/image-region.zh-CN.png) |
| **点选 Word 段落定向改写** | **手机横屏加选演示（模拟）** |
| [![单独改写观察目标](assets/paragraph-revision.zh-CN.png)](assets/paragraph-revision.zh-CN.png) | [![调整第二个选框时仍能看到第一个选框](assets/mobile-selection.zh-CN.png)](assets/mobile-selection.zh-CN.png) |

</details>

---

## Install via AI Agent / 让 AI 帮你一键安装

This repository ships with a deterministic, machine-readable installation playbook ([`INSTALL_FOR_AI.md`](INSTALL_FOR_AI.md)) and [`llms.txt`](llms.txt) for Antigravity, Claude Code, Codex, Cursor, and Paseo Agents.

Give your AI agent this prompt:

> Read `https://raw.githubusercontent.com/fiyen/paseo-dark-doc-editor/main/INSTALL_FOR_AI.md` and install Dark Doc Editor into my Paseo daemon. Follow all safety confirmation gates.

或者直接发给你的 AI 助手：

> 请阅读 `https://raw.githubusercontent.com/fiyen/paseo-dark-doc-editor/main/INSTALL_FOR_AI.md`，按照其中的确认步骤帮我在本机 Paseo 中安装并验证 Dark Doc Editor 插件。

---

<a id="install"></a>
## Install or upgrade / 安装与升级

Requires Paseo 0.21.6 or newer, enabled plugins and npm on the daemon host. Choose **one** source. 请在守护进程所在主机执行命令。同一插件只选一种安装来源。

**Existing managed installation / 已从商店或 Git 安装**

Save your work and close any active Office editor before updating. Review the source and revision in the prompt. Use the runtime ID reported by `paseo plugin ls` if yours differs.

```bash
paseo plugin ls
paseo plugin update dark-doc-editor
```

商店安装只获取已经审核的版本。新版审核期间，更新命令会获取当前已获批的版本。通过本地目录安装的用户请更新自己的源码和依赖，再重载插件。请勿直接修改 Paseo 托管目录。

**New registry installation / 从商店首次安装**

```bash
paseo plugin add fiyen/dark-doc-editor
```

**New installation pinned to 2.1.0 / 按 Git 标签首次安装**

```bash
paseo plugin install git:fiyen/paseo-dark-doc-editor --ref v2.1.0
```

Verify with `paseo plugin ls` and reopen the file tab. Direct Git installs and registry installs have different update paths. [Paseo publishing and update rules](https://paseo.sh/docs/plugins/publishing#plugin-registry)

## File support / 支持格式

| Files | What you can do | 使用提示 |
| --- | --- | --- |
| DOCX | Select text, review tracked paragraphs and patch text in paragraphs and table cells | 编辑模式使用 ONLYOFFICE，审阅模式可按段落定位 |
| PPTX | Play supported animations in ONLYOFFICE and select a region from the current frame | 桌面放映时可右键框住动画中的画面，手机放映使用静态页图 |
| DOC, WPS, RTF, ODT, PPT, DPS, ODP | Preview or open in a compatible Office editor. Convert to DOCX or PPTX before structured edits | 转换后先检查版式，并保留原文件 |
| HTML, HTM | Interact with live pages, preview printed pages and revise identifiable text blocks | 先切到目标画面再框选。动态生成的文字可能需要修改源码 |
| PNG, JPG, JPEG, WEBP, GIF, BMP, SVG | View, select, annotate and send visual references | 具体图像修改能力取决于目标会话和可用工具 |

## Built-in Agent Tools / 内置 Agent 工具

Dark Doc Editor registers seven tools for interactive Paseo agents that support plugin tools.

| Tool | Purpose |
| --- | --- |
| `doc_editor_list` | List supported files with their roles and review counts |
| `doc_editor_auto_label` | Read and classify a user-requested batch of unmarked files in the selected session |
| `doc_editor_file_roles` | Find existing target paths and label generated files in batches. Manual labels take priority. |
| `doc_editor_read_feedback` | Read open pin annotations, native Word/PowerPoint comments, tracked changes, and user edit diffs |
| `doc_editor_read_structure` | Inspect HTML text blocks (`h:N`), indexed `.docx` paragraphs/tables (`p:N`, `t:T:rR:cC:pP`) and `.pptx` slides/tables/notes (`s:S:sh:H:p:P`, `s:S:t:T:rR:cC:pP`, `s:S:note:p:P`) |
| `doc_editor_patch_paragraphs` | Update text in DOCX, PPTX and HTML blocks by ID with optional one-shot annotation resolution |
| `doc_editor_resolve_notes` | Mark handled annotations, native comments, and direct-edit diffs as resolved |

---

## Optional Environment Setup / 可选环境配置

### 1. Canvas Mode Dependencies (Zero Docker)

Install LibreOffice and Poppler on the Paseo daemon host for Office review. Paginated HTML prefers Chrome or Chromium and falls back to LibreOffice. Images open directly.

```bash
# Ubuntu / Debian
sudo apt-get update && sudo apt-get install -y libreoffice poppler-utils fonts-noto-cjk

# macOS (Homebrew)
brew install --cask libreoffice && brew install poppler
```

### 2. ONLYOFFICE Document Server (Optional, Linux Docker Helper)

If you want WYSIWYG Word, WPS or PowerPoint editing on desktop/web, start a local ONLYOFFICE Community Edition container using the bundled helper script (inspect it before running with `sudo`):

```bash
# Locate installed plugin path first via `paseo plugin ls dark-doc-editor`
sudo bash "<PLUGIN_DIR>/scripts/start-onlyoffice.sh"
```

- Listens on `http://127.0.0.1:8088` by default.
- Automatically applies `allowPrivateIPAddress` / `allowMetaIPAddress`, mounts `~/.local/share/fonts`, and allows `docker0` through UFW if active.
- Need a Docker pull proxy? Pass `DOCKER_PROXY_URL=http://127.0.0.1:<port>` explicitly when invoking the script.
- To sync newly added CJK or Windows fonts into ONLYOFFICE:
  ```bash
  sudo bash "<PLUGIN_DIR>/scripts/sync-onlyoffice-fonts.sh"
  ```

### 3. Plugin Settings

Configure options in Paseo under **Settings > Plugins > Dark Doc Editor**:

- **Interface Language**: `auto` (follows Paseo app language) / `en` / `zh-CN` / `zh-TW` / `ja` / `ko` (also syncs ONLYOFFICE toolbar language)
- **Preferred Mode**: `auto` / `onlyoffice` / `canvas`
- **ONLYOFFICE URL**: default `http://127.0.0.1:8088`
- **Reviewer Display Name**: default `Reviewer` (written as the author of Word comments & Track Changes in ONLYOFFICE)
- **Auto Backup**: creates pre-write snapshots inside the workspace before modifying documents (enabled by default)
- **Canvas Render DPI**: `96`–`220` (default `150`)
- **Dark Paper**: optional dark paper styling

---

<a id="privacy"></a>
## Permissions and data / 权限与数据

- The plugin runs with the daemon user's permissions. It reads workspace files, writes requested edits, and keeps review state, backups and conflicts under `.paseo-doc-editor/`. Rendered pages are cached under `~/.cache/dark-doc-editor/` on the host. Treat caches and backups as sensitive.
- The bridge listens on host network interfaces, prefers port 18791 and uses temporary access URLs for documents. Restrict access to trusted networks. The configured ONLYOFFICE server receives files opened there. Open only trusted HTML, whose scripts and external resources may access the network.
- Interactive agents can use seven document tools and receive instructions for editing and read-only questions. Sending an instruction or invoking tools can disclose paths, file content, quoted text, images including context outside the selection, comments, diffs, attachments and tool results to the configured AI provider.
- 插件按守护进程用户权限运行。文档服务器可接收打开的文件，HTML 脚本和外部资源可能联网。选区图、周边文字、批注和工具读取的内容可能传给模型服务商。请核对会话和文件授权，妥善保管备份、预览缓存和访问链接。
- The managed Git build installs the locked runtime packages `jszip`, `sharp` and `html2canvas` with npm lifecycle scripts disabled. Optional Docker and font scripts can make privileged host changes. Read them before use.

## Development & Testing / 本地开发与测试

Clone outside `~/.paseo/plugins/`:

```bash
git clone https://github.com/fiyen/paseo-dark-doc-editor.git
cd paseo-dark-doc-editor
npm ci --ignore-scripts
npm run typecheck
npm test
paseo plugin install "$(pwd)"
```

After code changes, reload without restarting the daemon:

```bash
npm run typecheck && paseo plugin reload dark-doc-editor
```

---

## Authors & License / 作者与许可协议

- **Authors / 作者**: [fiyen](https://github.com/fiyen) and **Gemini Neon**
- **License / 许可协议**: Released under the **[PolyForm Noncommercial License 1.0.0](LICENSE)** (`PolyForm-Noncommercial-1.0.0`).
  - **Allowed / 允许**：Personal use, study, hobby projects, academic/public research, and noncommercial organizations（允许个人使用、学习研究、业余项目及教育/科研/公益等非营利组织使用与非商用修改分发）。
  - **Prohibited / 禁止**：Commercial use without separate authorization（未经作者另行授权，禁止任何形式的商业使用、商业产品集成或商业分发）。
  - **Required Notice / 保留声明**：`Required Notice: Copyright (c) 2026 fiyen and Gemini Neon (https://github.com/fiyen/paseo-dark-doc-editor)`（详见 [`NOTICE`](NOTICE)）。
