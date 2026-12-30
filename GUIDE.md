# Dark Doc Editor 2.1 user guide

[简体中文](GUIDE.zh-CN.md) · [Install or upgrade](README.md#install) · [Release notes](CHANGELOG.md)

Select the chart and its conclusion together when you want an agent to check the arithmetic. Save a note if you plan to send several changes later. Use a native Word comment for feedback that should travel with the file.

## Open a file

Choose **Doc Editor** in the Paseo sidebar, filter by file type or search by name. From an agent conversation, enter `/docedit` or provide a path relative to the current workspace.

```text
/docedit docs/Urban canopy.pptx
```

Substitute your own filename. The files and rendering tools live on the Paseo daemon host. Check the file, selection preview and recipient above the input before sending.

## Choose the editor chat

Choose a chat in the editor’s chat or notes tab. The editor immediately saves that recipient for this workspace. Switching Paseo tabs, viewing an older note’s chat or choosing a different recipient for one auto-label request leaves this preference intact. Desktop and mobile restore the same workspace choice on reopen.

Before you make a choice, the editor suggests the chat that opened the document. If your chosen chat becomes unavailable, sending pauses until the chat returns or you select another one.

## Find files by purpose

In **Switch Document** or the document home screen, use the role button next to a file to mark it as **Target**, **Demo**, **Reference** or **Process**. A lock indicates a manual choice, which AI cannot replace. **Reset to auto** clears the label. Roles follow workspace-relative paths and leave file names, content and review comments intact.

- **Working files** hides process files. The picker keeps the current file, pinned files and pending work visible. Targets have their own group.
- Search includes hidden process files. Select **Process** or **All roles** to browse them. Combine a role with any format filter.
- Unmarked previews, dated archive folders and files under the top-level outputs and experiments folders are treated as process files. Reclassify any deliverables there as targets.
- Interactive Paseo sessions that support tools and added instructions are prompted to look up stable paths, revise authorized targets in place and label outputs in batches. This guidance does not control other programs. Label a new path after an external rename.

### Auto-label existing files

In **Switch Document**, search or filter first if needed. The **Auto-label** count shows how many unmarked files match. Check the chat beside the button. It defaults to the active editor chat and can be switched to another chat in this workspace.

One click queues a single request. The chat uses paths and conversation context to label files in batches. Uncertain, changed or already labeled files are skipped. The list shows progress and refreshes after completion. If the chat cannot use the Dark Doc Editor tool, check its reply before retrying.

## Download originals

On desktop, click the download arrow beside a file. In the picker, pending changes in the current ONLYOFFICE document must sync successfully before the transfer starts.

### On your phone

Tap the filename at the top to open **Switch Document**. The current file appears first. Tap the download icon beside any file to transfer it over the current Paseo connection without switching documents or opening a browser.

Wait for edits to finish saving. The transfer uses the last saved original on the host. Keep the list open while the file transfers. Large files show a percentage. Choose where to save the file or which app to open it with in the system share sheet. Options vary by device and installed apps.

## Ask about an HTML chart

Open a trusted HTML file in Live HTML. Right-drag to include both the dates and the values. Choose **Ask**, check the selected content and the receiving chat, then send. The blue box includes Thursday and Friday. The two orange notes stay separate.

![Open a report, select two days and ask about the difference](assets/quick-start.png)

## Example — check a slide and revise just the conclusion

![Two selected regions link the Riverside bars to a change of 11 percentage points. Two saved notes remain pending.](assets/slide-review.png)

1. Open a PPTX in **Review**. Right-drag around both Riverside bars and their values.
2. Hold Ctrl or ⌘ and right-drag around the number on the right. Check that the selection card says **2 regions**. Expand **Details** to inspect the associated objects.
3. Choose **Ask** and enter “Coverage rose from 18% to 29%. Should this say 11 percent or 11 percentage points?” Ask directs the agent to answer without editing.
4. Check the blue selections, choose **Revise** and enter “Use the chart as evidence. Change only the callout to ‘Up 11 percentage points in four years’. Keep the chart, type size and colors.” Click **Revise selection**.
5. Wait for the updated file. Use **Compare** when available to check the figures and line breaks. The two numbered notes are still available for a separate batch.

**Check the scope.** An active selection takes priority over pending notes. Clear the selection card with × to return to the batch. Check the pending count before sending. Clearing the selection keeps saved notes.

## Desktop and web

In Edit, select text in ONLYOFFICE. Check the quote and destination in the side panel before requesting a change. For paragraph edits in a .wps file, first save a DOCX copy and check its layout.

![Selecting the bird count instructions in ONLYOFFICE and preparing a revision](assets/onlyoffice-edit.png)

| Task | Action | Expected result |
| --- | --- | --- |
| Review a paragraph | Select text in Edit, or click a paragraph or select text in Review | The selection card shows the quote. Specify which facts and formatting to preserve |
| Work in the PowerPoint editor | In ONLYOFFICE, click one picture or shape or select text inside it | The object or text and current slide appear beside the conversation. An ordinary click leaves an unsent instruction alone |
| Select part of a slide, image or interactive page | Right-drag, or click Select and drag once with the left button | A blue rectangle follows the pointer. Single-use selection ends on release |
| Pick a whole object | Alt-click an identifiable PPTX shape or HTML element | The selection follows the object bounds when available |
| Link distant areas | Hold Ctrl or ⌘ while adding areas. In Review you can change pages between selections | Up to 24 regions. Specify which are references and which should change |
| Refine a box in Review | Drag the edges or the interior. Focus a box and press the arrow keys | Shift increases the step. Escape cancels a drag |
| Present slides | Choose Present in Edit or Review. Click or press Right Arrow to advance the animation or slide | Right-drag, Alt-drag or turn on box selection. Use the side panel to save a note, ask a question or request a change |
| Review an interactive HTML presentation | Navigate to the intended step before drawing | The plugin can record route, element, animation step and scroll position. Check the target again if the page changes |

Use **Edit** for native Office formatting, moving objects and Word change tracking. Use **Review** for paginated reading or cross-page selections without ONLYOFFICE. Use live preview for interactive HTML.

**Mark an animation step.** Desktop playback starts on the current slide in ONLYOFFICE when available. Wait for the element to appear, then draw a box to capture that part of the live frame. Hold Ctrl or ⌘ to add another region. Drawing does not advance the show. Automatic timings continue. The side panel also works in full screen. Close it to resume keyboard navigation. Esc cancels a selection in progress or exits the show. Animation and media support depend on ONLYOFFICE. If your version is incompatible, use **Review → More → Static slideshow**.

Mobile and desktop installations without ONLYOFFICE use rendered slides with rotation, speaker notes and selection. This mode does not play object animations.

**Insert in chat** puts a text reference into Paseo’s own composer on desktop, where you can add your own attachments. To include a selection image automatically, use the plugin's Ask or Revise action.

### Keyboard shortcuts

Focus the plugin panel first. The embedded editor, a web page or a text field can handle its own keystrokes.

| Keys | Action |
| --- | --- |
| B | Toggle one-shot box selection on visual files |
| F8 | Toggle focus mode |
| Alt + ↑ / ↓ | Move to the previous or next unresolved note |
| Ctrl + Enter | Send from the plugin input |
| Ctrl + Shift + Enter | Save a note with an active selection in Revise mode. In other cases this can send the request |
| Esc | Cancel the drag or close the active overlay |

## Phone and tablet

1. Open an image, slide or HTML page in **Doc**. Hold still for **one second** away from interactive controls. Drag when the blue dot appears, or tap **Select** to start directly.
2. If a swipe opens a side panel, hold one corner on an image or non-interactive HTML content, lift at the blue dot, then tap the opposite corner. On a slide, tap Select first for this two-corner gesture. Tap the dot to cancel.
3. Drag the edges to resize or the interior to move. Tap **Add** and draw again immediately. Previous regions stay visible. Floating controls hide during drawing and adjustment. Tap without dragging to go back and keep earlier selections.
4. Check the selection count, then choose a note, question or revision. Move the tray if it covers content in landscape. Failed pages retry automatically and can also be tapped to retry.

## Notes, comments and edits

On desktop or web, select a paragraph or region and choose **Revise**. Paste an image, drop files or use the paperclip. Choose **Save Note** or press Ctrl + Shift + Enter (⌘ + Shift + Enter on macOS). Each file can be up to 25 MB. A note with only attachments is marked as reference material.

The note lists file names and sizes. Copies stay in the workspace under `.paseo-doc-editor/`, outside the original document. Sending pending notes includes the associated files and their note numbers. A missing or changed copy stops the batch. Removing a note leaves saved file copies in the workspace.

| Purpose | Action | What happens |
| --- | --- | --- |
| Queue work for an agent | Select content, enter an instruction and save a note | The plugin stores it in the workspace under `.paseo-doc-editor/`. Sharing the original file alone leaves the note behind |
| Leave feedback for a coauthor | Create a native Word comment | The comment stays inside the DOCX and travels with it |
| Include a Word comment in a request | Check it manually or start it with `@ai` | Outstanding, unsent comments with the prefix are preselected. Uncheck anything you want to exclude |
| Supply your manual changes as context | Select relevant entries in Edits | Only selected changes are added to the batch |

Pending, sent and resolved are separate states. After the agent finishes and resolves a note, check the updated file. Unchecked comments do not become instructions automatically. Agents reading a document with the provided tools may still see its contents.

## Verify or recover a change

- **Location.** ONLYOFFICE and a phone preview may paginate differently. The preview verifies the paragraph against rendered lines, including tracked text where available. If you see “Paragraph location unverified”, check the quote and reselect. PPTX anchors can follow slide and object IDs across reordering. Verify selections after replacing objects.
- **Attachments.** A rendered slide or image crop can include context outside a red outline. Live PowerPoint capture uses the visible region itself. Live HTML and editor captures are temporary. Reselect after reopening if needed. When a preview is unavailable, check the location-only notice. Review nearby confidential content before sending.
- **Version changes.** Save or sync the editor before selecting again. If delivery is unconfirmed or a note could not be synchronized, check the target conversation before resending.
- **Compare and restore.** After a desktop revision request, compare text or rendered images when available. Restore first backs up the current file and then restores the **entire previous file**. The plugin holds up to 12 snapshots totaling 64 MiB in memory. Large files, eviction, a reload or a subsequent edit can make a snapshot unavailable. Keep an independent copy of important work.

## Requirements and limits

- Direct text-block edits support DOCX, PPTX and HTML/HTM. For .wps or .doc paragraph edits, keep the original, save a DOCX copy and check the layout. Convert older presentations to PPTX first. Image changes require an agent with suitable tools.
- Install LibreOffice and Poppler on the daemon host for paginated Office review. Paginated HTML prefers Chrome or Chromium. Direct image viewing needs no Office converter.
- Desktop and web Office editing requires a configured ONLYOFFICE Document Server. If the embedded presentation editor cannot report the slide bounds, switch to Review.
- Open only trusted HTML. Scripts and remote resources can make network requests. Image understanding and file access depend on the selected agent's model and permissions. See [data handling](README.md#privacy).
