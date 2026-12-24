# Dark Doc Editor for Paseo

Dual-mode Word & WPS document editor and AI collaboration workspace plugin for [Paseo](https://paseo.sh) — combining **ONLYOFFICE WYSIWYG editing**, **zero-Docker Canvas paginated review & lossless OOXML patching**, and **native Paseo `AgentChat` integration**.

双模式 Word / WPS 文档编辑与 Agent 协同改稿 [Paseo](https://paseo.sh) 插件：融合 **ONLYOFFICE 所见即所得编辑**、**零 Docker 高保真 Canvas 分页审阅与无损改字** 以及 **原生 Paseo `AgentChat` 多模态对话**。

**License**: [PolyForm Noncommercial 1.0.0](LICENSE) (Personal / Noncommercial Use Only · 仅限个人与非商用) · **Authors**: [fiyen](https://github.com/fiyen) & Gemini Neon · **Requires**: Paseo `>=0.21.6`

---

## Screenshots / 界面预览

### Desktop / Web — English UI (ONLYOFFICE Edit + Native `AgentChat` & Targeted Revision)
![Desktop English ONLYOFFICE & AgentChat workspace](assets/screenshot-en-desktop-editor.jpg)

### Mobile (Android / iOS) — English UI (Document Pages & Review Notes)
<table>
  <tr>
    <td align="center" width="50%"><img src="assets/screenshot-en-mobile-doc.jpg" alt="Mobile document page viewer (English UI)" /><br/><sub>Paginated Document View & Selection Bar</sub></td>
    <td align="center" width="50%"><img src="assets/screenshot-en-mobile-notes.jpg" alt="Mobile page notes and resolution (English UI)" /><br/><sub>Page Notes & Agent Resolution</sub></td>
  </tr>
</table>

<details>
<summary>简体中文界面截图 / Simplified Chinese UI Screenshots</summary>

#### 桌面端 — ONLYOFFICE 编辑与原生 `AgentChat` 同屏协同
![Desktop Chinese ONLYOFFICE & AgentChat workspace](assets/screenshot-desktop-workspace.jpg)

#### 桌面端 — 定向选中段落与原地改文 / 只读问答
![Targeted paragraph edit and Q&A](assets/screenshot-desktop-targeted-edit.jpg)

#### 移动端（Android / iOS）— 文档 / 会话 / 标记三栏视图
<table>
  <tr>
    <td align="center" width="33%"><img src="assets/screenshot-mobile-doc.jpg" alt="Mobile document page viewer (zh-CN)" /><br/><sub>分页文档阅读</sub></td>
    <td align="center" width="33%"><img src="assets/screenshot-mobile-chat.jpg" alt="Mobile native AgentChat (zh-CN)" /><br/><sub>原生会话协同</sub></td>
    <td align="center" width="33%"><img src="assets/screenshot-mobile-notes.jpg" alt="Mobile pin annotations (zh-CN)" /><br/><sub>标记与自动结单</sub></td>
  </tr>
</table>

</details>

---

## Install via AI Agent / 让 AI 帮你一键安装

This repository ships with a deterministic, machine-readable installation playbook ([`INSTALL_FOR_AI.md`](INSTALL_FOR_AI.md)) and [`llms.txt`](llms.txt) for Antigravity, Claude Code, Codex, Cursor, and Paseo Agents.

Give your AI agent this prompt:

> Read `https://raw.githubusercontent.com/fiyen/paseo-dark-doc-editor/main/INSTALL_FOR_AI.md` and install Dark Doc Editor into my Paseo daemon. Follow all safety confirmation gates.

或者直接发给你的 AI 助手：

> 请阅读 `https://raw.githubusercontent.com/fiyen/paseo-dark-doc-editor/main/INSTALL_FOR_AI.md`，按照其中的确认步骤帮我在本机 Paseo 中安装并验证 Dark Doc Editor 插件。

---

## Quick Install / 快速安装

Ensure plugins are enabled in your Paseo daemon (`Settings > Plugins > Enable plugins`), then run:

确保 Paseo 已开启插件开关（**设置 > 插件 > 启用插件**），然后执行：

```bash
paseo plugin install git:fiyen/paseo-dark-doc-editor --ref main
```

Verify the plugin is running:

```bash
paseo plugin ls dark-doc-editor
```

---

## Core Features / 核心特性

- **Dual-Mode Editing / 双模式互补**
  - **ONLYOFFICE Mode (Desktop / Web)**: Full Word/WPS layout fidelity, native comments, Track Changes, dark UI shell, optional dark paper view, and in-place partial updates when agents patch paragraphs.
  - **Canvas Mode (Desktop / Web / iOS / Android — Zero Docker)**: High-fidelity paginated rendering via LibreOffice + Poppler, supporting text selection, box highlights, numbered pin annotations, and direct lossless `.docx` paragraph/table-cell editing.
- **Native Paseo `AgentChat` Collaboration / 原生会话协同**
  - Embeds Paseo's native `AgentChat` beside the document with full image paste/upload and file attachment support.
  - Cleanly separates **Edit mode** (`[DarkDoc快改]`, single-step fast lossless paragraph patching) from **Ask mode** (`[DarkDoc提问]`, strictly read-only Q&A).
- **Smart Review Triage / 批注与修改精细分流**
  - Native Word comments prefixed with `@ai` (or `＠ai`) are queued for AI action; ordinary human review comments stay untouched for collaborators.
  - User direct edits are opt-in when sending batch feedback so manual edits never hijack agent prompts.
  - **Stale ONLYOFFICE Callback Guard**: Rejects delayed late `status=2` callbacks from superseded ONLYOFFICE sessions so newer disk edits are never overwritten, quarantining unsaved comments into conflict snapshots.
- **Lossless OOXML Engine / 无损 OOXML 引擎**
  - Parses and patches `.docx` paragraphs and table cells directly via `jszip` while preserving paragraph styles, run formatting, fonts, table borders, embedded images, comments, and OMML math equations.
- **Fast Multi-Host Bridge Probing / 多通道极速桥接**
  - Fixed preferred local bridge port (`18791`, automatic ephemeral fallback) with first-wins parallel origin probing across localhost, Tailscale, and LAN plus preferred-host head-start caching.
- **Mobile Ready / 移动端原生适配**
  - Dedicated mobile layout (`Doc | Chat | Notes` / `文档 | 会话 | 标记`) with continuous paginated document browsing, pinch-to-zoom, native `AgentChat`, and Android edge-to-edge keyboard inset handling.
- **Full 5-Language i18n / 完整五语种国际化**
  - Built-in support for **English**, **简体中文**, **繁體中文**, **日本語**, and **한국어** across desktop, web, mobile, agent prompts (`[DarkDocFastEdit]` / `[DarkDocAsk]` and `[DarkDoc快改]` / `[DarkDoc提问]`), and the embedded ONLYOFFICE toolbar. Follows Paseo's **Settings > Language** automatically (`auto`) or can be overridden per host in plugin settings.

---

## Supported Formats / 支持格式

| Format | Canvas Preview & Annotations | Lossless XML Patching | ONLYOFFICE WYSIWYG Editing |
| --- | :---: | :---: | :---: |
| `.docx` | Yes | Yes (paragraphs & tables) | Yes (Word) |
| `.pptx` | Yes | Yes (slides, grouped shapes, tables & speaker notes) | Yes (Presentation) |
| `.doc`, `.wps`, `.rtf`, `.odt` | Yes | Convert to `.docx` / ONLYOFFICE | Yes (Word) |
| `.ppt`, `.dps`, `.odp` | Yes | Convert to `.pptx` / ONLYOFFICE | Yes (Presentation) |

---

## Built-in Agent Tools / 内置 Agent 工具

When an interactive Paseo agent opens, Dark Doc Editor registers five tools automatically:

| Tool | Purpose |
| --- | --- |
| `doc_editor_list` | List Word, WPS, and PowerPoint files in the workspace with annotation, comment, revision, and edit counts |
| `doc_editor_read_feedback` | Read open pin annotations, native Word/PowerPoint comments, tracked changes, and user edit diffs |
| `doc_editor_read_structure` | Inspect indexed `.docx` paragraphs/tables (`p:N`, `t:T:rR:cC:pP`) and `.pptx` slides/tables/notes (`s:S:sh:H:p:P`, `s:S:t:T:rR:cC:pP`, `s:S:note:p:P`) |
| `doc_editor_patch_paragraphs` | Losslessly patch `.docx` or `.pptx` blocks (preserving styles, layouts, animations, borders, images, and math) with optional one-shot annotation resolution |
| `doc_editor_resolve_notes` | Mark handled annotations, native comments, and direct-edit diffs as resolved |

---

## Optional Environment Setup / 可选环境配置

### 1. Canvas Mode Dependencies (Zero Docker)

Install LibreOffice and Poppler on the Paseo daemon host:

```bash
# Ubuntu / Debian
sudo apt-get update && sudo apt-get install -y libreoffice poppler-utils fonts-noto-cjk

# macOS (Homebrew)
brew install --cask libreoffice && brew install poppler
```

### 2. ONLYOFFICE Document Server (Optional, Linux Docker Helper)

If you want full WYSIWYG Word/WPS editing on desktop/web, start a local ONLYOFFICE Community Edition container using the bundled helper script (inspect it before running with `sudo`):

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

## Data Privacy & Security / 数据隐私与安全说明

- **Local Workspace Storage**: Documents, automatic backups, conflict snapshots, and sidecar review metadata (`.paseo-doc-editor/`) stay strictly inside your active workspace directory.
- **Agent Provider Disclosure**: When you dispatch selected paragraphs, annotations, comments, diffs, or chat attachments to an agent—or when an agent invokes `doc_editor_*` tools—that selected content is sent to the AI model provider configured for that Paseo agent.
- **Token-Gated Bridge**: Local bridge URLs use random per-session tokens and strictly validate workspace boundaries so files outside the active workspace cannot be accessed.
- **Trusted Plugin Scope**: Like all Paseo plugins, Dark Doc Editor runs unsandboxed on your daemon host. Review the source code and scripts before installing or granting `sudo` for optional Docker/font helpers.

---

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
