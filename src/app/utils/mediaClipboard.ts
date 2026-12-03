import { originalMediaKind } from "./media";

export const MEDIA_PASTE_HELP = "可按 Ctrl+V / ⌘V 粘贴，或直接把图片、视频文件拖入此处，也可选择文件上传。";

/** Only consume binary files; text, HTML and remote URLs are not attachments. */
export function mediaFilesFromTransfer(data: Pick<DataTransfer, "files" | "items">): File[] {
  const files = Array.from(data.files ?? []);
  const candidates = files.length ? files : Array.from(data.items ?? [])
    .filter(item => item.kind === "file")
    .map(item => item.getAsFile())
    .filter((file): file is File => Boolean(file));
  return candidates.filter(file => originalMediaKind(file));
}

function preferredMediaType(types: readonly string[]) {
  // Some clipboard items contain a video and its thumbnail: consume the video once.
  const videos = types.filter(type => type.startsWith("video/"));
  if (videos.length) return ["video/mp4", "video/quicktime", "video/webm", "video/x-m4v", "video/3gpp", "video/3gpp2"]
    .find(type => videos.includes(type)) || videos[0];
  return ["image/png", "image/jpeg", "image/webp"].find(type => types.includes(type))
    || types.find(type => type.startsWith("image/"));
}

function extensionFor(type: string) {
  const known: Record<string, string> = { "image/jpeg": "jpg", "video/quicktime": "mov", "video/x-m4v": "m4v", "video/3gpp": "3gp", "video/3gpp2": "3g2" };
  return known[type] || type.split("/")[1].split(";", 1)[0].replace(/[^a-z0-9]/gi, "") || "bin";
}

export async function readClipboardMedia(
  clipboard: Pick<Clipboard, "read"> | undefined = typeof navigator === "undefined" ? undefined : navigator.clipboard,
): Promise<File[]> {
  if (!clipboard?.read) throw new Error(`当前浏览器不支持直接读取剪贴板媒体。${MEDIA_PASTE_HELP}`);
  let items: ClipboardItem[];
  try { items = await clipboard.read(); }
  catch { throw new Error(`未能读取剪贴板，请允许浏览器读取。${MEDIA_PASTE_HELP}`); }
  const files: File[] = [];
  for (const item of items) {
    const type = preferredMediaType(item.types);
    if (!type) continue;
    let blob: Blob;
    try { blob = await item.getType(type); }
    catch { throw new Error(`浏览器未能提供${type.startsWith("video/") ? "视频原文件" : "图片文件"}。${MEDIA_PASTE_HELP}`); }
    if (blob.type && !blob.type.startsWith(type.startsWith("video/") ? "video/" : "image/")) throw new Error(`剪贴板没有提供对应的媒体原文件。${MEDIA_PASTE_HELP}`);
    if (!blob.size) throw new Error(`剪贴板中的媒体文件为空，请重新复制文件。${MEDIA_PASTE_HELP}`);
    files.push(new File([blob], `粘贴-${Date.now()}-${files.length + 1}.${extensionFor(type)}`, { type }));
  }
  if (!files.length) throw new Error(`剪贴板中没有可读取的图片或视频文件。部分浏览器不支持按钮读取视频；请复制视频文件后按 Ctrl+V / ⌘V，或拖入文件上传。`);
  return files;
}
