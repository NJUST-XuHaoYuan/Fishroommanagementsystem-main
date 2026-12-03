import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type Dispatch,
  type DragEvent as ReactDragEvent,
  type SetStateAction,
} from "react";
import { toast } from "sonner";
import { mediaAuthSessionKey, originalMediaKind, uploadOriginalMedia } from "./media";
import { mediaFilesFromTransfer, readClipboardMedia } from "./mediaClipboard";

type RecordMediaDraft = { photos: string[]; videos: string[] };
type UploadSource = "picker" | "clipboard" | "drop";
type ExpectedMediaKind = "image" | "video" | undefined;
type UploadScope = {
  enabled: boolean;
  contextKey: string | number | undefined;
  authKey: string;
  mounted: boolean;
  pendingCount: number;
  reading: boolean;
  dragDepth: number;
  status: string;
};

function hasFilePayload(data: DataTransfer) {
  return (data.files?.length || 0) > 0
    || Array.from(data.types ?? []).includes("Files")
    || Array.from(data.items ?? []).some(item => item.kind === "file");
}

function uploadedLabel(photoCount: number, videoCount: number) {
  return [photoCount > 0 ? `${photoCount} 张照片` : "", videoCount > 0 ? `${videoCount} 个视频` : ""].filter(Boolean).join("、");
}

export function useRecordMediaUpload<T extends RecordMediaDraft>(
  setDraft: Dispatch<SetStateAction<T>>,
  enabled = true,
  contextKey?: string | number,
) {
  const [, render] = useState(0);
  const authKey = mediaAuthSessionKey();
  const scopeRef = useRef<UploadScope | null>(null);
  // A new owner invalidates every earlier read, upload and queued draft updater.
  if (!scopeRef.current || scopeRef.current.enabled !== enabled || scopeRef.current.contextKey !== contextKey || scopeRef.current.authKey !== authKey) {
    scopeRef.current = { enabled, contextKey, authKey, mounted: true, pendingCount: 0, reading: false, dragDepth: 0, status: "" };
  }
  const scope = scopeRef.current;
  const isCurrent = useCallback(() => scopeRef.current === scope && scope.mounted && scope.enabled && mediaAuthSessionKey() === scope.authKey, [scope]);
  const refresh = useCallback(() => { if (isCurrent()) render(value => value + 1); }, [isCurrent]);
  useLayoutEffect(() => {
    scope.mounted = true;
    return () => { scope.mounted = false; };
  }, [scope]);

  const uploadFiles = useCallback(async (
    input: ArrayLike<File> | Iterable<File> | null,
    expectedKind?: ExpectedMediaKind,
    source: UploadSource = "picker",
  ) => {
    if (!isCurrent() || !input) return;
    const files = Array.from(input);
    const accepted = files.map(file => ({ file, kind: originalMediaKind(file) }))
      .filter((entry): entry is { file: File; kind: "image" | "video" } => Boolean(entry.kind) && (!expectedKind || entry.kind === expectedKind));
    if (!accepted.length) {
      toast.error(expectedKind === "image" ? "请选择图片文件" : expectedKind === "video" ? "请选择视频文件" : "没有可上传的图片或视频文件");
      return;
    }
    if (accepted.length < files.length) toast.info("已忽略不支持的文件");
    scope.pendingCount += accepted.length;
    refresh();
    toast.info(source === "clipboard" ? "正在上传剪贴板中的媒体文件…" : source === "drop" ? "正在上传拖入的媒体文件…" : "媒体原文件上传中…");
    const photos: string[] = [], videos: string[] = [];
    let failedCount = 0, firstError = "";
    try {
      for (const { file, kind } of accepted) {
        if (!isCurrent()) return;
        try {
          const url = await uploadOriginalMedia(file, {
            onProgress: ({ phase, percent }) => {
              if (!isCurrent()) return;
              scope.status = phase === "processing" ? (kind === "video" ? "视频处理中…" : "图片保存中…") : `${kind === "video" ? "视频" : "图片"}上传 ${percent}%`;
              refresh();
            },
          });
          if (!isCurrent()) return;
          if (kind === "image") photos.push(url); else videos.push(url);
        } catch (error) {
          if (!isCurrent()) return;
          failedCount++;
          if (!firstError) firstError = error instanceof Error ? error.message : "媒体上传失败，请重试";
        }
      }
      if (!isCurrent()) return;
      if (photos.length || videos.length) {
        setDraft(draft => isCurrent() ? { ...draft, photos: [...draft.photos, ...photos], videos: [...draft.videos, ...videos] } : draft);
        const label = uploadedLabel(photos.length, videos.length);
        toast.success(source === "clipboard" ? `已粘贴并上传 ${label}` : source === "drop" ? `已拖入并上传 ${label}` : `已上传 ${label}`);
      }
      if (failedCount) toast.error(failedCount === 1 ? firstError : `${failedCount} 个文件上传失败：${firstError}`);
    } finally {
      scope.pendingCount = Math.max(0, scope.pendingCount - accepted.length);
      if (!scope.pendingCount) scope.status = "";
      refresh();
    }
  }, [isCurrent, refresh, scope, setDraft]);

  const pasteFromClipboard = useCallback(async () => {
    if (!isCurrent() || scope.reading || scope.pendingCount > 0) return;
    scope.reading = true;
    refresh();
    try {
      const files = await readClipboardMedia();
      if (!isCurrent()) return;
      scope.reading = false;
      refresh();
      await uploadFiles(files, undefined, "clipboard");
    } catch (error) {
      if (isCurrent()) toast.error(error instanceof Error ? error.message : "剪贴板读取失败，请按 Ctrl+V / ⌘V 或拖入文件上传");
    } finally {
      scope.reading = false;
      refresh();
    }
  }, [isCurrent, refresh, scope, uploadFiles]);

  const pasteFiles = useCallback((event: ReactClipboardEvent<HTMLElement>) => {
    if (!isCurrent() || event.defaultPrevented) return;
    const files = mediaFilesFromTransfer(event.clipboardData);
    if (!files.length) return; // Text entry retains its ordinary paste behavior.
    event.preventDefault();
    event.stopPropagation();
    void uploadFiles(files, undefined, "clipboard");
  }, [isCurrent, uploadFiles]);

  const onDragEnter = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (!hasFilePayload(event.dataTransfer)) return;
    event.preventDefault(); event.stopPropagation();
    if (!isCurrent()) return;
    scope.dragDepth++;
    refresh();
  }, [isCurrent, refresh, scope]);
  const onDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (!hasFilePayload(event.dataTransfer)) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer.dropEffect = isCurrent() ? "copy" : "none";
  }, [isCurrent]);
  const onDragLeave = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (!isCurrent() || !scope.dragDepth) return;
    event.preventDefault(); event.stopPropagation();
    scope.dragDepth = Math.max(0, scope.dragDepth - 1);
    refresh();
  }, [isCurrent, refresh, scope]);
  const onDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
    if (event.defaultPrevented || !hasFilePayload(event.dataTransfer)) return;
    event.preventDefault(); event.stopPropagation();
    if (!isCurrent()) return;
    scope.dragDepth = 0;
    refresh();
    void uploadFiles(mediaFilesFromTransfer(event.dataTransfer), undefined, "drop");
  }, [isCurrent, refresh, scope, uploadFiles]);

  return {
    dropZoneProps: { onDragEnter, onDragOver, onDragLeave, onDrop },
    isDragging: enabled && scope.dragDepth > 0,
    isUploading: enabled && scope.pendingCount > 0,
    isReadingClipboard: enabled && scope.reading,
    isBusy: enabled && (scope.pendingCount > 0 || scope.reading),
    uploadStatus: scope.status,
    pasteFromClipboard,
    pasteFiles,
    uploadImages: (files: ArrayLike<File> | Iterable<File> | null) => uploadFiles(files, "image"),
    uploadVideos: (files: ArrayLike<File> | Iterable<File> | null) => uploadFiles(files, "video"),
  };
}
