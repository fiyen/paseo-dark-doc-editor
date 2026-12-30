Dark Doc Editor opens Word and WPS documents, PowerPoint slides, HTML pages and images beside a Paseo conversation. Highlight text or select several areas, then ask a question, request a revision or save notes for later.

## Working with a selection

On desktop and web, right-drag around a visual detail. Hold Ctrl or ⌘ to add another region. For example, select a chart and its conclusion, then ask the agent to check the figures. In a compatible ONLYOFFICE presentation editor, you can also select an individual picture, shape or text. Choose Present to start on the current slide. Click to advance the animation, then right-drag to capture the visible frame. The selection opens in the side panel without advancing the slide.

On a phone, hold still for one second and drag on an image, slide or non-interactive page area. Tap Add to keep the existing boxes and draw another. To avoid horizontal swipes, set one corner with a hold and tap the opposite corner. For slides, enter Select first for the two-corner gesture.

Use Ask for a question or Revise for a file change. Confirm the recipient and preview before sending. Clear the selection to send pending notes as a batch. Saved notes are separate from native document comments. Unsent Word comments beginning with `@ai` are preselected for review.

The editor remembers the recipient you select for each workspace. Desktop notes can include files. You can download saved originals from the file list. Mobile downloads require the host app’s file and sharing support.

## Finding files

Filter by purpose to separate working documents and demonstrations from references and intermediate files. Set a label manually or choose Auto-label to queue classification of matching unmarked files in a workspace chat. Manual labels take priority. Labeling leaves filenames unchanged.

The screenshots use sample data. The landscape example simulates the mobile reader and selection controls.

## Setup

The plugin requires Paseo 0.21.6 or later and npm on the daemon host. It provides a sidebar entry, file and agent panels, and the `/docedit` command. It supports desktop, web, iOS and Android. Host settings include language, preferred mode, reviewer name, preview resolution and backups.

- Images open directly. Office page previews use LibreOffice and Poppler. For paginated HTML, Chrome or Chromium is preferred.
- Desktop and web Office editing requires a reachable ONLYOFFICE Document Server. Configure its address, optional JWT secret and callback host in plugin settings. Optional Linux scripts can set up Docker and refresh fonts. Inspect the scripts before granting privileges.
- Direct text changes support DOCX paragraphs and tables, PPTX shapes, tables and speaker notes, and HTML text blocks. For paragraph edits in .wps or .doc files, keep the original, save a DOCX copy and check the layout. Convert older presentations to PPTX first. Animation support depends on ONLYOFFICE. Mobile and desktop installations without ONLYOFFICE use static slides. Desktop users can also choose Review → More → Static slideshow.

## Data and access

The plugin runs with the daemon user's permissions. It reads and edits workspace files, saves review state and backups under `.paseo-doc-editor/`, caches rendered previews on the host and invokes local rendering tools. A host HTTP bridge listens on network interfaces and uses session URLs for documents. Restrict access to trusted networks. The configured ONLYOFFICE server receives documents opened there. Live HTML runs page scripts and can load external resources. Open trusted files only.

The plugin stores role labels and copies of attached note files under `.paseo-doc-editor/`. Removing a note leaves its attachment copies on disk. Sending pending notes includes the attached files. Downloads on mobile use the app cache and system share sheet.

Compatible interactive agents receive document tools and instructions for edits, questions and reusing existing output paths. Auto-label makes the selected relative paths available to the chosen chat. It uses paths and conversation context to infer file roles. Sending requests and using tools can share paths, quotes, notes, nearby content, selected images, attachments and tool results with the agent's model provider. Live captures are temporary. If unavailable, a request can carry location information alone. Image understanding and editing depend on the chosen agent.

[User guide](https://github.com/fiyen/paseo-dark-doc-editor/blob/main/GUIDE.md)
