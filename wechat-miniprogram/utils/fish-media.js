// Nothing is uploaded by the chooser. Keep temporary paths local until the
// member has read the disclosure and confirmed the current points quote.
const limit = 7 * 1024 * 1024;
function nativeCall(owner, method, options, fallback) {
  return new Promise((resolve, reject) => {
    if (!owner || typeof owner[method] !== "function") return reject(new Error("请更新微信后再选择影像"));
    owner[method]({ ...options, success: resolve, fail(error) {
      if (/cancel/.test(error?.errMsg || "")) return reject(Object.assign(new Error("已取消"), { cancelled: true }));
      reject(new Error(fallback));
    } });
  });
}

async function compact(item, kind) {
  let path = item.tempFilePath;
  let size = Number(item.size);
  if (typeof path !== "string" || !path || !Number.isSafeInteger(size) || size < 1) throw new Error("未能读取这份影像，请重新选择");
  if (kind === "video" && !(item.duration >= 1 && item.duration <= 15.1)) throw new Error("请选 1 至 15 秒的视频");
  if (kind === "video" && size > limit) {
    const video = await nativeCall(wx, "compressVideo", { src: path, quality: "medium" }, "视频压缩失败，请剪短后再试");
    path = video.tempFilePath;
    size = Number(video.size);
    if (path && (!Number.isSafeInteger(size) || size < 1)) {
      const file = await nativeCall(wx.getFileSystemManager(), "getFileInfo", { filePath: path }, "未能读取压缩视频，请重试");
      size = Number(file.size);
    }
  }
  if (kind === "photo" && (size > limit / 3 || /\.hei[cf]$/i.test(path))) {
    const photo = await nativeCall(wx, "compressImage", { src: path, quality: 82, compressedWidth: 1600 }, "照片过大，请压缩后重试");
    path = photo.tempFilePath;
    const stat = await nativeCall(wx.getFileSystemManager(), "getFileInfo", { filePath: path }, "未能读取压缩照片，请重试");
    size = Number(stat.size);
  }
  if (!path || !Number.isSafeInteger(size) || size < 1 || size > limit) throw new Error("影像大于 7 MB，请裁剪或压缩后重试");
  return { path, size, poster: kind === "video" ? item.thumbTempFilePath || "" : path,
    seconds: kind === "video" ? Math.round(item.duration) : 0 };
}

async function choose(kind, existing = []) {
  const count = kind === "video" ? 1 : 3 - existing.length;
  if (count < 1) throw new Error("最多选择 3 张照片");
  const result = await nativeCall(wx, "chooseMedia", {
    count, mediaType: [kind === "video" ? "video" : "image"], sourceType: ["album", "camera"],
    maxDuration: 15, sizeType: ["compressed"], camera: "back",
  }, "无法选取影像，请检查相机或相册权限");
  if (!Array.isArray(result.tempFiles) || !result.tempFiles.length || result.tempFiles.length > count) {
    throw new Error("未能读取影像，请重新选择");
  }
  const next = [...existing];
  for (const item of result.tempFiles) {
    const file = await compact(item, kind);
    if (!next.some(other => other.path === file.path)) next.push(file);
  }
  if (next.reduce((n, file) => n + file.size, 0) > limit) throw new Error("影像合计超过 7 MB，请减少照片或压缩后再试");
  return next;
}

async function encode(files) {
  const result = [];
  let total = 0;
  for (const file of files) {
    const { data } = await nativeCall(wx.getFileSystemManager(), "readFile",
      { filePath: file.path, encoding: "base64" }, "未能读取影像，请重新选择");
    if (typeof data !== "string" || !data || (total += data.length) > Math.ceil(limit / 3) * 4 + 8) {
      throw new Error("无法读取或文件过大，请重新选择");
    }
    result.push(data);
  }
  return result;
}

module.exports = { choose, encode };
