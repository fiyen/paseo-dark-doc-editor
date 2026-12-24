Dark Doc Editor brings dual-mode Word and WPS document editing, review, and agent collaboration into Paseo.

## What it does

- Opens and edits Word, WPS, and PowerPoint files (`.docx`, `.doc`, `.wps`, `.rtf`, `.odt`, `.pptx`, `.ppt`, `.dps`, `.odp`) beside your Paseo agents in a dark-friendly workspace shell on desktop, web, iOS, and Android.
- Provides two complementary editing modes backed by one unified annotation, diff, and agent workflow:
  - **ONLYOFFICE mode**: embeds a local ONLYOFFICE Document Server (Community Edition) for full Word, WPS, and PowerPoint layout fidelity, direct WYSIWYG editing, native comments, track changes, and in-place partial paragraph updates when agents revise text.
  - **Canvas review and lossless edit mode**: renders paginated pages and slides locally using LibreOffice and Poppler with no Docker required, supporting text selection, box highlights, numbered pin annotations, and lossless `.docx` and `.pptx` text patching.
- Integrates Paseo's native `AgentChat` panel beside the document (supporting text, images, and file attachments), with separate edit and ask workflows (`[DarkDocFastEdit]` / `[DarkDoc快改]` for single-paragraph edits and `[DarkDocAsk]` / `[DarkDoc提问]` for read-only Q&A).
- Localized in five languages (`English`, `简体中文`, `繁體中文`, `日本語`, and `한국어`) across desktop, web, mobile, and the embedded ONLYOFFICE toolbar, automatically following Paseo's language setting with an optional per-host override.
- Separates reviewer-facing native Word comments from AI-targeted comments (prefixing a native comment with `@ai` queues it for agent dispatch while leaving normal comments untouched) and keeps manual direct edits opt-in when dispatching feedback.
- Exposes five built-in agent tools (`doc_editor_list`, `doc_editor_read_feedback`, `doc_editor_read_structure`, `doc_editor_patch_paragraphs`, and `doc_editor_resolve_notes`) so agents can inspect feedback, apply lossless `.docx` updates while preserving styles, borders, images, and OMML math equations, and mark items resolved.

## How it works

- The server entry starts a local HTTP bridge on the daemon host (default preferred port `18791`, falling back to an ephemeral port if busy) protected by random per-session tokens.
- Clients discover the fastest reachable bridge origin across localhost, Tailscale, and LAN candidates using a first-wins parallel probe with immediate abort of slow addresses and cached preferred-host head-start.
- Before saving ONLYOFFICE callbacks, the bridge validates session versions to prevent delayed stale callbacks from overwriting newer disk edits, quarantining any unsaved comments into a conflict snapshot inside the workspace.
- In Canvas mode, `.docx` files are parsed and patched directly at the OOXML level with `jszip`, keeping paragraph styles, run formatting, table borders, embedded images, and OMML math intact.

## Setup

- **Requirements**: Paseo `>=0.21.6` on the daemon host and client app. Supported daemon operating systems include Linux, macOS, and Windows.
- **Canvas mode (optional, no Docker)**: requires LibreOffice (`soffice`) and Poppler (`pdftoppm`, `pdftotext`) installed on the daemon host `PATH`.
- **ONLYOFFICE mode (optional, desktop/web)**: requires a reachable ONLYOFFICE Document Server configured in **Settings > Plugins > Dark Doc Editor** (default `http://127.0.0.1:8088`). Helper scripts in `scripts/` assist with launching ONLYOFFICE via Docker and syncing host or CJK fonts on Linux.
- **Plugin settings** (stored per host in **Settings > Plugins > Dark Doc Editor**):
  - Interface language (`auto`, `en`, `zh-CN`, `zh-TW`, `ja`, or `ko`)
  - Preferred mode (`auto`, `onlyoffice`, or `canvas`)
  - ONLYOFFICE Document Server URL and optional JWT secret
  - ONLYOFFICE reviewer display name (defaults to `Reviewer`)
  - Optional host address override for Docker container callbacks
  - Dark paper rendering toggle, automatic pre-write backups (enabled by default), and Canvas render DPI (`96`–`220`, default `150`)

## Capabilities, data handling, and limits

- **Contributions**: registers full-page document home and editor screens, a sidebar header item, an agent panel (`Doc Editor`), a file panel for `.docx`, `.doc`, `.wps`, `.rtf`, and `.odt` files, a `/docedit` slash command, Command Center entries, a composer pill, a plugin settings screen, and an `agent.open.before` hook that attaches the five document tools and fast-edit/Q&A system rules to interactive agents.
- **Data read and where it is sent**: document contents, automatic backups, conflict snapshots, and sidecar review state are stored locally inside the active workspace (`.paseo-doc-editor/`). When you send selected text, pin annotations, native comments, edit diffs, or chat attachments to an agent—or when an agent reads or patches a document through `doc_editor_*` tools—that content is transmitted to the AI model provider configured for that Paseo agent. Local bridge traffic stays between the Paseo app, the daemon host, and your local ONLYOFFICE server when enabled.
- **Permissions and limits**: runs as an unsandboxed trusted Paseo plugin on the daemon host. Lossless XML patching edits `.docx` and `.pptx` files directly; legacy formats (`.doc`, `.wps`, `.rtf`, `.odt`, `.ppt`, `.dps`, `.odp`) can be previewed in Canvas mode, converted via LibreOffice, or edited through ONLYOFFICE. Mobile clients (iOS and Android) use the Canvas paginated view and native `AgentChat` rather than embedding ONLYOFFICE. Optional font-sync automation scripts in `scripts/` require explicit host administrator action and are never executed automatically without user consent.
