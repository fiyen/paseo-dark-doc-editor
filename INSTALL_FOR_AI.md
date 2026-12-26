# Dark Doc Editor — AI Agent Installation & Operations Guide

```yaml
schema: ai-install-guide/v1
plugin_id: dark-doc-editor
package_name: paseo-dark-doc-editor
release: v2.0.0
registry_id: fiyen/dark-doc-editor
repository: https://github.com/fiyen/paseo-dark-doc-editor
license: PolyForm-Noncommercial-1.0.0
authors:
  - fiyen
  - Gemini Neon
min_paseo_version: "0.21.6"
default_bridge_port: 18791
default_onlyoffice_url: "http://127.0.0.1:8088"
runtime_dependencies:
  - jszip
  - sharp
  - html2canvas
optional_host_tools:
  canvas_mode:
    - soffice (LibreOffice)
    - pdftoppm (Poppler)
    - pdftotext (Poppler)
  onlyoffice_mode:
    - docker
    - onlyoffice/documentserver:latest
```

This guide is written for AI coding agents (Antigravity, Claude Code, Codex, Cursor, Paseo Agents, etc.) installing and configuring **Dark Doc Editor** on a user's Paseo daemon host. Follow steps in order and respect every confirmation gate.

---

## Mandatory Safety Gates (Do NOT Skip)

1. **Trusted Plugin Consent**: Paseo plugins execute unsandboxed code on the daemon host and inside the Paseo client. Never enable `pluginsEnabled` or install a plugin without explicit user confirmation.
2. **Host Privilege Consent**: Canvas mode requires no Docker and no `sudo`. ONLYOFFICE Docker setup (`scripts/start-onlyoffice.sh`) and optional passwordless font sync (`scripts/enable-auto-font-sync.sh`) touch Docker, UFW, or `/etc/sudoers.d/`. **Ask the user explicitly before running any `sudo`, Docker, firewall, or system-package command.**
3. **Never Edit Managed Plugin Storage**: If installed from Git (`git:fiyen/paseo-dark-doc-editor`), Paseo manages files under `<paseo-home>/plugins/`. Never make manual source edits inside `<paseo-home>/plugins/`; clone to a user-owned folder if development edits are needed.
4. **Never Restart the Paseo Daemon**: Use `paseo reload --json` for `config.json` changes and `paseo plugin reload dark-doc-editor` for plugin code reloads. Restarting the daemon may terminate active agents (including yourself).

---

## Step 1 — Pre-flight Audit (Read-Only)

Run this read-only check on the target Paseo daemon host:

```bash
paseo --version
paseo daemon status --json
node --version
which soffice pdftoppm pdftotext docker 2>&1 || true
```

Verify:
- `paseo --version` is `>= 0.21.6`.
- Note the daemon `home` path from `paseo daemon status --json` (typically `~/.paseo`).
- Record whether `soffice` + `pdftoppm` + `pdftotext` (for Canvas mode) and `docker` (for optional ONLYOFFICE mode) are installed.

---

## Step 2 — Check and Enable Global `pluginsEnabled`

Inspect `<home>/config.json` (read-only):

```bash
python3 -c 'import json, os, sys; p=os.path.expanduser(sys.argv[1]); d=json.load(open(p)) if os.path.exists(p) else {}; print("pluginsEnabled =", d.get("pluginsEnabled", False))' ~/.paseo/config.json
```

- If `pluginsEnabled` is already `true`, proceed directly to **Step 3**.
- If `pluginsEnabled` is `false` or missing, **STOP** and ask the user with this exact disclosure:

  > Plugins are trusted, unsandboxed code. Backend plugin code can access your daemon machine, including files, processes, credentials, and network services. Client plugin code runs inside the Paseo app. May I enable plugins on this daemon?

- Only after the user approves, set `"pluginsEnabled": true` in `<home>/config.json` (preserving all other keys), then reload config:

```bash
paseo reload --json
```

Verify the JSON output includes `"pluginsEnabled"` in `appliedPaths`.

---

## Step 3 — Install Dark Doc Editor

Run `paseo plugin ls` first. For an existing installation, preserve its source and see Step 8. For a new registry installation, use `paseo plugin add fiyen/dark-doc-editor` to receive the latest approved commit. Registry review can lag behind Git releases. For a new installation of exactly 2.0.0, use Option A. For source development, use Option B. Only use one source per runtime ID.

### Option A — Install a specific Git release

```bash
paseo plugin install git:fiyen/paseo-dark-doc-editor --ref v2.0.0
```

Alternative HTTPS URL form (equivalent):

```bash
paseo plugin install https://github.com/fiyen/paseo-dark-doc-editor.git --ref v2.0.0
```

Notes:
- `paseo-plugin.json` includes `"build": [["npm", "ci", "--omit=dev", "--ignore-scripts"]]`, so Paseo automatically installs the `jszip`, `sharp` and `html2canvas` runtime dependencies from the committed `package-lock.json`.
- To target a remote daemon, prepend `--host <url>` before `plugin install`.

### Option B — Local Clone (For Development / Custom Builds)

Do **not** clone inside `~/.paseo/plugins/`. Use a normal user directory:

```bash
git clone https://github.com/fiyen/paseo-dark-doc-editor.git ~/paseo-plugins/paseo-dark-doc-editor
cd ~/paseo-plugins/paseo-dark-doc-editor
npm ci --ignore-scripts
npm run typecheck
paseo plugin install "$(pwd)"
```

---

## Step 4 — Verify Plugin Startup & Local Bridge

```bash
paseo plugin ls dark-doc-editor
paseo plugin logs dark-doc-editor
curl -fsS --noproxy '*' http://127.0.0.1:18791/__dde__/ping
```

Expected results:
- `paseo plugin ls dark-doc-editor` reports `STATUS: running`.
- `curl` returns JSON: `{"ok":true,"bridgeId":"..."}` (if port `18791` was already in use, inspect `paseo plugin logs dark-doc-editor` for the fallback ephemeral port).

If `STATUS` is `failed`, inspect `paseo plugin logs dark-doc-editor`, fix the reported error, and run `paseo plugin reload dark-doc-editor`.

---

## Step 5 — Optional rendering tools

Images open directly. For paginated HTML, check for Google Chrome or Chromium and Poppler. For Office pages, check for LibreOffice and Poppler. Open trusted HTML only.

Skip this step if `soffice`, `pdftoppm`, and `pdftotext` were already found in Step 1. Ask the user before installing OS packages:

- **Ubuntu / Debian**:
  ```bash
  sudo apt-get update && sudo apt-get install -y libreoffice poppler-utils fonts-noto-cjk
  ```
- **macOS (Homebrew)**:
  ```bash
  brew install --cask libreoffice
  brew install poppler
  ```
- **Fedora**:
  ```bash
  sudo dnf install -y libreoffice poppler-utils google-noto-sans-cjk-fonts
  ```
- **Arch Linux**:
  ```bash
  sudo pacman -S --needed libreoffice-fresh poppler noto-fonts-cjk
  ```

Canvas mode works immediately once `soffice`, `pdftoppm`, and `pdftotext` are on `PATH` (no plugin restart required, though `paseo plugin reload dark-doc-editor` clears cached tool detection immediately).

---

## Step 6 — Optional: Start Local ONLYOFFICE Document Server (Desktop/Web WYSIWYG)

ONLYOFFICE is **optional** (Canvas mode works without Docker). Ask the user before running Docker or `sudo`.

1. Locate the plugin directory:
   ```bash
   paseo plugin ls dark-doc-editor
   ```
   Copy the `DIRECTORY` path shown as `<PLUGIN_DIR>`.

2. Start ONLYOFFICE Community Edition on `127.0.0.1:8088` (configures private-IP download access, mounts `~/.local/share/fonts`, and opens UFW for `docker0` if UFW is active on Linux):
   ```bash
   sudo bash "<PLUGIN_DIR>/scripts/start-onlyoffice.sh"
   ```
   - Optional environment variables:
     - `ONLYOFFICE_PORT=8088` (host loopback port)
     - `ONLYOFFICE_CONTAINER_NAME=paseo-onlyoffice-docs`
     - `ONLYOFFICE_IMAGE=onlyoffice/documentserver:latest`
     - `DOCKER_PROXY_URL=http://127.0.0.1:<port>` (only if the user explicitly uses a local Docker pull proxy)

3. Verify ONLYOFFICE health:
   ```bash
   curl -fsS --noproxy '*' http://127.0.0.1:8088/healthcheck
   ```
   Expected output: `true`.

4. Optional CJK / Windows font sync into ONLYOFFICE:
   - One-time manual sync:
     ```bash
     sudo bash "<PLUGIN_DIR>/scripts/sync-onlyoffice-fonts.sh"
     ```
   - Opt-in passwordless auto-sync (only if the user explicitly requests automatic font re-indexing on upload; installs `/usr/local/bin/paseo-sync-onlyoffice-fonts` owned by `root:root` and a narrow sudoers rule for that single helper):
     ```bash
     sudo bash "<PLUGIN_DIR>/scripts/enable-auto-font-sync.sh"
     ```

---

## Step 7 — Post-Install User Configuration

Inform the user they can open **Settings > Plugins > Dark Doc Editor** in Paseo to customize:
- **Interface Language** (`uiLanguage`, default `auto` — follows Paseo's language across `en`, `zh-CN`, `zh-TW`, `ja`, and `ko`, and syncs ONLYOFFICE toolbar language).
- **ONLYOFFICE Reviewer Name** (`onlyofficeUserName`, default `Reviewer`) — author label written into Word native comments and Track Changes.
- **Preferred Mode** (`auto` | `onlyoffice` | `canvas`).
- **ONLYOFFICE URL** (default `http://127.0.0.1:8088`) and optional **JWT Secret**.
- **Auto Backup** (default `true` — backs up original files before writes).
- **Canvas Render DPI** (`96`–`220`, default `150`) and **Dark Paper** toggle.

Usage entry points inside Paseo:
- Sidebar header item: **文档编辑** (Document Home)
- Agent panel: **Doc Editor** (or slash command `/docedit [path/to/file.docx]`)
- Opening a supported Word, WPS, PowerPoint, HTML or image file from the explorer. See [the user guide](GUIDE.md) and [中文指南](GUIDE.zh-CN.md) for a selection walkthrough.

---

## Step 8 — Maintenance & Troubleshooting Matrix

| Symptom | Likely Cause | Exact Remediation |
|---|---|---|
| Plugin shows `disabled` | Global `pluginsEnabled` is `false` or plugin disabled | Enable `pluginsEnabled` (Step 2) or run `paseo plugin enable dark-doc-editor` |
| `npm ci` fails during Git install | No internet access or missing `npm` on daemon host | Ensure Node.js + npm are installed on the daemon host, or clone locally with dependencies pre-installed (Option B) |
| ONLYOFFICE shows `errorCode: -4` (download failed) | ONLYOFFICE blocks private/bridge IPs or host UFW blocks `docker0` | Re-run `sudo bash "<PLUGIN_DIR>/scripts/start-onlyoffice.sh"` (applies `allowPrivateIPAddress` + `ufw allow in on docker0`) |
| ONLYOFFICE loads slowly from remote laptop/Tailscale | Unreachable LAN candidates or stale origin | Verify daemon port `18791` is reachable over Tailscale/LAN; click **刷新** (Refresh) in the editor top bar |
| Missing CJK / custom fonts in ONLYOFFICE | Fonts not yet indexed inside container | Place `.ttf`/`.otf`/`.ttc` into `~/.local/share/fonts/00-dark-doc-editor-synced` (or upload via editor UI) and run `sudo bash "<PLUGIN_DIR>/scripts/sync-onlyoffice-fonts.sh"` |
| Canvas mode reports missing tools | `soffice` or `pdftoppm`/`pdftotext` missing | Install LibreOffice + Poppler (Step 5), then run `paseo plugin reload dark-doc-editor` |

### Update, Reload, and Uninstall

```bash
# Update a managed installation after checking the source and runtime ID
paseo plugin update dark-doc-editor

# Reload after local source edits
paseo plugin reload dark-doc-editor

# Disable without removing settings
paseo plugin disable dark-doc-editor

# Remove plugin (note: also clears saved host plugin settings)
paseo plugin remove dark-doc-editor
```
