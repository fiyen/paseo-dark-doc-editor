Dark Doc Editor opens Word and WPS documents, PowerPoint slides, HTML pages and images beside a Paseo conversation. Highlight text or select several areas, then ask a question, request a revision or save notes for later.

## Working with a selection

On desktop and web, right-drag around a visual detail. Hold Ctrl or ⌘ to add another region. For example, select a chart and its conclusion, then ask the agent to check the figures. In a compatible ONLYOFFICE presentation editor, you can also select an individual picture, shape or text. Review and Present show the rectangle while you draw.

On a phone, hold still for one second and drag on an image, slide or non-interactive page area. Tap Add to keep the existing boxes and draw another. To avoid horizontal swipes, set one corner with a hold and tap the opposite corner. For slides, enter Select first for the two-corner gesture.

Use Ask for a question or Revise for a file change. Confirm the recipient and preview before sending. Clear the selection to send pending notes as a batch. Saved notes are separate from native document comments. Unsent Word comments beginning with `@ai` are preselected for review.

The screenshots use sample data. The landscape example simulates the mobile reader and selection controls.

## Setup

The plugin requires Paseo 0.21.6 or later and npm on the daemon host. It provides a sidebar entry, file and agent panels, and the `/docedit` command. It supports desktop, web, iOS and Android. Host settings include language, preferred mode, reviewer name, preview resolution and backups.

- Images open directly. Office page previews use LibreOffice and Poppler. For paginated HTML, Chrome or Chromium is preferred.
- Desktop and web Office editing requires a reachable ONLYOFFICE Document Server. Configure its address, optional JWT secret and callback host in plugin settings. Optional Linux scripts can set up Docker and refresh fonts. Inspect the scripts before granting privileges.
- Direct text changes support DOCX paragraphs and tables, PPTX shapes, tables and speaker notes, and HTML text blocks. For paragraph edits in .wps or .doc files, keep the original, save a DOCX copy and check the layout. Convert older presentations to PPTX first. Slide playback uses rendered images. If the editor cannot report slide geometry, use Review.

## Data and access

The plugin runs with the daemon user's permissions. It reads and edits workspace files, saves review state and backups under `.paseo-doc-editor/`, caches rendered previews on the host and invokes local rendering tools. A host HTTP bridge listens on network interfaces and uses session URLs for documents. Restrict access to trusted networks. The configured ONLYOFFICE server receives documents opened there. Live HTML runs page scripts and can load external resources. Open trusted files only.

Interactive agents receive document tools and instructions for edits and questions. Sending requests and using tools can share paths, quotes, notes, nearby content, selected images, attachments and tool results with the agent's model provider. Live captures are temporary. If unavailable, a request can carry location information alone. Image understanding and editing depend on the chosen agent.

[User guide](https://github.com/fiyen/paseo-dark-doc-editor/blob/main/GUIDE.md)
