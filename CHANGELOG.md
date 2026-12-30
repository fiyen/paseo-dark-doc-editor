# Dark Doc Editor release notes / 更新说明

## Dark Doc Editor 2.1.0 · 2026-12-31

[中文使用指南](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.1.0/GUIDE.zh-CN.md) · [English guide](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.1.0/GUIDE.md)

### 放映时框选动画，按用途整理文件

- **PPT 放映**。桌面端从当前页开始播放 ONLYOFFICE 支持的动画。单击或按右方向键推进。右键拖动或按住 Alt 拖动，框住当前画面后可提问、修改或存为标记。选区按实际放映页定位，排除黑边。手机端仍使用静态页图。桌面端可在「审阅」的更多菜单中选择「静态放映」。
- **用途筛选与自动标注**。在「切换文档」中按用途筛选，点文件旁的标签设置用途。点「自动标注」可让所选会话根据相对路径和会话内容为匹配的未标记文件分类。人工标签优先。兼容会话会收到沿用已有稿件路径的指引。
- **下载与附件**。点文件旁的下载箭头获取已保存的原件。兼容的手机端可通过系统面板保存或分享。桌面端可将附件随选区存为标记，稍后随标记一起发送。每个附件上限 25 MB。副本保存在工作区，删除标记后仍保留。
- **接收会话与保存**。编辑器按工作区记住手动选择的接收会话。会话不可用时暂停发送。改进了 ONLYOFFICE 保存确认和 Word 并发编辑处理，保留相互冲突的版本供核对。修正手机端 Word 段落选区与标记的对齐。

### Review live slides and organize workspace files

- **Present slides.** Desktop playback starts on the current slide. Click or press Right Arrow to advance supported ONLYOFFICE animations. Right-drag or Alt-drag to capture the visible frame, with the correct slide number and no black margins. Mobile uses static slides. On desktop, use **Review → More → Static slideshow** for the same fallback.
- **Organize files.** Filter by purpose or label files manually. Auto-label asks the selected chat to classify matching unmarked files using relative paths and chat context. Manual labels take precedence. Compatible agents receive guidance to reuse existing output paths.
- **Download and attach.** Download saved originals from the file list. Compatible mobile clients open the system share sheet. Desktop notes accept files up to 25 MB each. Sending pending notes includes their attachments. Removing a note leaves the workspace copies on disk.
- **Keep the intended recipient and edits.** Each workspace remembers the chosen editor chat and pauses sending if it becomes unavailable. This update improves ONLYOFFICE save confirmation, preserves conflicting Word edits for comparison and corrects mobile paragraph marker alignment.

## Dark Doc Editor 2.0.1 · 2026-12-27

This release adds a plugin icon and separate English and Simplified Chinese galleries. Each shows PowerPoint selection, a three-step [HTML walkthrough](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.0.1/assets/quick-start.png), a live chart, a selected image region, Word review, ONLYOFFICE editing and a simulated mobile view. The desktop images show Paseo 0.22.4 with sample content. The guides explain how to prepare WPS files for paragraph edits. Runtime code, permissions and dependencies are unchanged.

本次更新增加插件图标和中英文配图，展示 PPT 多处框选、[网页提问三步图解](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.0.1/assets/quick-start.zh-CN.png)、实时报表、图片局部修改、Word 段落审阅、ONLYOFFICE 编辑及手机横屏加选。桌面截图来自 Paseo 0.22.4，使用演示材料，手机画面为模拟效果。按段落修改 .wps 文件前，请先另存为 DOCX 并检查版式。本次未更改运行代码、权限或依赖。

[English guide](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.0.1/GUIDE.md) · [中文使用指南](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.0.1/GUIDE.zh-CN.md)

## Dark Doc Editor 2.0.0

Released 2026-12-26 · [中文使用指南](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.0.0/GUIDE.zh-CN.md) · [English guide](https://github.com/fiyen/paseo-dark-doc-editor/blob/v2.0.0/GUIDE.md)

## 从 Word 改稿到多格式审阅

- **PowerPoint**。在 ONLYOFFICE 中选图片、形状或文字，也能右键拖动。插件按实际幻灯片边界换算位置，排除工具栏和缩略图。审阅与放映中的选框会跟随鼠标。支持演讲者备注、旋转和按幻灯片及对象编号定位。
- **多处框选**。桌面端按 Ctrl 或 ⌘ 加选，最多 24 处。适合同时核对一张图和一段结论。用插件提问或修改时，可随请求附上文件版本、页码、选区坐标、对象编号和局部截图。截图不可用时会提示。
- **HTML 和图片**。可在交互页面切到目标步骤再选取，识别可修改的 HTML 文本块，也可对常见图片格式直接框选。识图交给会话模型，无需额外部署识别服务。
- **移动端**。长按约一秒再拖动，也可用两角法减少横向滑动。加选可直接画下一框，原有框持续显示，浮动操作条在绘制时收起。支持横屏、缩放、草稿恢复和加载失败重试。
- **Word 与审阅记录**。校验修订段落与预览文字，无法确认位置时保留意见并提示核对。插件标记与 Word 批注分别保存。已发和已解决分开记录。桌面端可对比变更，在临时快照可用时恢复整份文件。
- **安装与权限**。沿用原插件 ID。Git 安装会按锁文件准备图像处理和网页截图依赖。HTML 分页保留 Chrome 的沙箱与本地文件访问限制。只预览可信 HTML，发送前检查所选内容与周边信息。

### 试用与升级

打开 `/docedit docs/deck.pptx`，换成工作区内的实际路径。右键框住图表，按 Ctrl 再框住结论，选择「提问」核对数字，或选「修改」写明只改哪一处。手机端点「加选」后直接拖动。

更新前请同步保存并关闭 Office 编辑页签。先用 `paseo plugin ls` 核对来源。托管安装按实际运行 ID 执行 `paseo plugin update dark-doc-editor`。商店安装跟随获批版本。按标签首次安装可使用 `paseo plugin install git:fiyen/paseo-dark-doc-editor --ref v2.0.0`。无需重复安装。

## What's new

- Select PowerPoint pictures, shapes or text inside a compatible ONLYOFFICE editor. Draw over the slide without counting toolbars or thumbnails. Review and Present now draw live rectangles and support rotation and speaker notes.
- Link up to 24 regions with Ctrl or ⌘. Use Ask or Revise to include page and object references, versioned coordinates and available image crops. Use Insert in chat for a text reference.
- Review interactive HTML at its current step and annotate images. Identify editable HTML text blocks. Visual interpretation uses the selected agent's model.
- On phones, hold for one second or use two corners. Add starts the next selection immediately and retains prior boxes. Drawing hides floating controls. Page retry and draft recovery help after interruptions.
- Verify Word paragraph pins against the current preview, including tracked changes. Ambiguous paragraphs remain editable in the note list. Track sent and resolved notes separately. Compare desktop revisions and restore a whole file while its temporary snapshot is available.
- The managed Git installation adds locked image and HTML capture dependencies. Paginated HTML keeps Chrome's sandbox and normal local-file restrictions. Open trusted pages only and check the selected context before sharing it.

### Upgrade

Save and close active Office editors. Check the source and runtime ID with `paseo plugin ls`. Update an existing managed installation with `paseo plugin update dark-doc-editor`, substituting your runtime ID if different. Registry users receive the approved revision. For a new direct Git installation pinned to this release, use `paseo plugin install git:fiyen/paseo-dark-doc-editor --ref v2.0.0`.
