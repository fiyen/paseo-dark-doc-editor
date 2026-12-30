import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { DocumentPickerRow, useDocumentDownload } from "../client/native-document-download";

const adapters = vi.hoisted(() => ({ issue: vi.fn(), launch: vi.fn(), feedback: vi.fn() }));
vi.mock("@getpaseo/plugin/client", () => ({
  openExternalUrl: adapters.launch,
  useRpc: () => adapters.issue,
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({ Icon: "Icon" }));
vi.mock("react-native", () => ({ Pressable: "Pressable", View: "View", Text: "Text", ActivityIndicator: "ActivityIndicator" }));
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, adapters.feedback],
  useRef: (current: unknown) => ({ current }),
  useEffect: vi.fn(),
}));

const first = {
  revision: "a".repeat(64), name: "报告.docx", size: 5, mimeType: "application/octet-stream",
  data: "QUJD", offset: 0,
};
const last = { ...first, data: "REU=", offset: 3 };

function mockPhone(appendSupported = true) {
  const shareAsync = vi.fn();
  const files = new Map<string, Buffer>();
  class FileSystemFile {
    constructor(readonly uri: string) {}
    get size() { return files.get(this.uri)?.length; }
    create(opts: { overwrite: boolean }) {
      if (opts.overwrite || files.has(this.uri)) throw new Error("overwrite");
      files.set(this.uri, Buffer.alloc(0));
    }
    write(data: string, opts: { append: boolean; encoding: BufferEncoding }) {
      const before = appendSupported && opts.append ? files.get(this.uri)! : Buffer.alloc(0);
      files.set(this.uri, Buffer.concat([before, Buffer.from(data, opts.encoding)]));
    }
  }
  vi.stubGlobal("expo", { modules: {
    FileSystem: { cacheDirectory: "file:///cache/", FileSystemFile },
    ExpoSharing: { shareAsync },
  } });
  return { files, shareAsync };
}

describe("mobile document picker", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });
  it("separates file selection from the download tap", () => {
    const onSelect = vi.fn(), onDownload = vi.fn();
    const row = DocumentPickerRow({
      theme: { colors: {} } as Parameters<typeof DocumentPickerRow>[0]["theme"], locale:"zh-CN",
      current:true, badgeColor:"black", busy:false, disabled:false, onSelect, onDownload, onSetRole:vi.fn(),
      doc: { name:first.name, folder:"docs", relPath:"docs/"+first.name, size:4, mtimeMs:1, version:"1:4",
        ext:"docx", openAnnotations:0, nativeComments:0, trackedChanges:0, pendingUserEdits:0 },
    });
    const { children } = row.props as { children: ReactElement<{onPress():void;accessibilityLabel:string}>[] };
    expect(children[2]!.props.accessibilityLabel).toBe("下载原文件 docs/报告.docx");
    children[2]!.props.onPress();
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    children[0]!.props.onPress();
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("uses only the Paseo RPC, keeps the name and shares one complete file for rapid taps", async () => {
    const { files, shareAsync } = mockPhone();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    adapters.issue.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
    const { download } = useDocumentDownload("ws", true, "zh-CN");
    await Promise.all([download(first.name), download("other.docx")]);
    expect(adapters.issue).toHaveBeenCalledTimes(2);
    expect(adapters.issue).toHaveBeenCalledWith({ workspaceId: "ws", relPath: first.name, offset: 0 });
    expect(adapters.issue).toHaveBeenCalledWith({ workspaceId: "ws", relPath: first.name, offset: 3, revision: first.revision });
    expect(adapters.feedback).toHaveBeenCalledWith(60);
    expect(shareAsync).toHaveBeenCalledTimes(1);
    const [uri, options] = shareAsync.mock.calls[0];
    expect(decodeURIComponent(uri)).toMatch(/\/报告\.docx$/);
    expect(files.get(uri)?.toString()).toBe("ABCDE");
    expect(options).toEqual({ dialogTitle: first.name, mimeType: first.mimeType });
    expect(fetch).not.toHaveBeenCalled();
    expect(adapters.launch).not.toHaveBeenCalled();
  });

  it("never launches a browser on clients without native sharing", async () => {
    vi.stubGlobal("expo", undefined);
    await useDocumentDownload("ws", true, "zh-CN").download(first.name);
    expect(adapters.issue).not.toHaveBeenCalled();
    expect(adapters.launch).not.toHaveBeenCalled();
    expect(adapters.feedback).toHaveBeenCalledWith(expect.stringContaining("Paseo 文件列表"));
  });

  it("does not share an incomplete file if append is unavailable, or if a revision changes", async () => {
    const unsupported = mockPhone(false);
    const { download } = useDocumentDownload("ws", true, "zh-CN");
    adapters.issue.mockResolvedValueOnce(first).mockResolvedValueOnce(last);
    await download(first.name);
    expect(unsupported.shareAsync).not.toHaveBeenCalled();
    const phone = mockPhone();
    adapters.issue.mockResolvedValueOnce(first).mockResolvedValueOnce({ ...last, revision: "changed" });
    await download(first.name);
    expect(phone.shareAsync).not.toHaveBeenCalled();
    adapters.issue.mockRejectedValueOnce(new Error("sensitive path"));
    await download(first.name);
    expect(JSON.stringify(adapters.feedback.mock.calls)).not.toContain("sensitive path");
    expect(adapters.launch).not.toHaveBeenCalled();
    adapters.issue.mockResolvedValue({ ...first, size: 3 });
    await download(first.name);
    await download(first.name);
    expect(phone.shareAsync).toHaveBeenCalledTimes(2);
    expect(phone.shareAsync.mock.calls[0][0]).not.toBe(phone.shareAsync.mock.calls[1][0]);
  });

  it("stops on picker close without starting a share for the previous workspace", async () => {
    const { shareAsync } = mockPhone();
    const { useEffect } = await import("react");
    const { download } = useDocumentDownload("ws", true, "zh-CN");
    const cleanup = vi.mocked(useEffect).mock.calls[0][0]();
    adapters.issue.mockResolvedValueOnce(first).mockImplementationOnce(() => {
      if (typeof cleanup === "function") cleanup();
      return Promise.resolve(last);
    });
    await download(first.name);
    expect(adapters.issue).toHaveBeenCalledTimes(2);
    expect(shareAsync).not.toHaveBeenCalled();
  });
});
