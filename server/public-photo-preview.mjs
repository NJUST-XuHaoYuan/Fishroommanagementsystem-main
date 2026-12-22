import { createConcurrencyLimiter } from "./concurrency-limiter.mjs";

const MAX_JPEG_BYTES = 512 * 1024;

export function isPublicPhotoPreviewKey(key) {
  return typeof key === "string" && !/[\\?#\x00-\x1f\x7f]/.test(key) &&
    !key.split("/").some(part => part === "." || part === "..") &&
    /(?:^|\/)original\/images\/[a-f0-9]{24}\.(?:jpe?g|png|webp|heic|heif)$/i.test(key);
}

async function readJpeg(response) {
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const encoding = response.headers.get("content-encoding");
  if (response.status !== 200 || type !== "image/jpeg" || !response.body ||
      (encoding && encoding !== "identity")) return null;
  const length = Number(response.headers.get("content-length") ?? MAX_JPEG_BYTES);
  if (!Number.isSafeInteger(length) || length < 5 || length > MAX_JPEG_BYTES) return null;
  const bytes = Buffer.allocUnsafe(length);
  let used = 0;
  for await (const chunk of response.body) {
    if (chunk.length > length - used) return null;
    bytes.set(chunk, used);
    used += chunk.length;
  }
  if ((response.headers.has("content-length") && used !== length) || used < 5 ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff ||
      bytes[used - 2] !== 0xff || bytes[used - 1] !== 0xd9) return null;
  // A chunked response must not retain its entire allocation in the cache.
  return used === length ? bytes : Buffer.from(bytes.subarray(0, used));
}

// The caller must verify the public token on *every* request, including hits.
// Only the bytes of the fixed-size, content-addressed derivative are shared.
export function createPublicPhotoPreviewHandler({
  getSignedUrl, fetchImpl = globalThis.fetch, timeoutMs = 4500,
  concurrency = 4, maxPending = 16, maxEntries = 128, maxCacheBytes = 16 * 1024 * 1024,
}) {
  const limiter = createConcurrencyLimiter({ concurrency, maxPending });
  const cache = new Map();
  const pending = new Map();
  let size = 0;

  async function load(key) {
    const controller = new AbortController();
    const { signal } = controller;
    // Include the queue, signing and body in the same deadline. Abort also
    // releases the limiter slot and closes any rejected upstream response.
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const deadline = new Promise(resolve => signal.addEventListener("abort", () => resolve(null), { once: true }));
    async function download() {
      await limiter.acquire({ signal });
      const url = await getSignedUrl(key);
      if (!url || signal.aborted) return null;
      const response = await fetchImpl(url, {
        method: "GET", redirect: "error", headers: { "Accept-Encoding": "identity" }, signal,
      });
      return readJpeg(response);
    }
    try {
      const bytes = await Promise.race([download(), deadline]);
      if (bytes && maxEntries > 0 && bytes.length <= maxCacheBytes) {
        while (cache.size >= maxEntries || size + bytes.length > maxCacheBytes) {
          const oldest = cache.keys().next().value;
          size -= cache.get(oldest).length;
          cache.delete(oldest);
        }
        cache.set(key, bytes);
        size += bytes.length;
      }
      return bytes;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      controller.abort();
      pending.delete(key);
    }
  }

  return async function servePhotoPreview(req, res, key, cacheControl) {
    if (!isPublicPhotoPreviewKey(key) || !["GET", "HEAD"].includes(req.method)) return false;
    if (req.aborted || res.destroyed) return true;
    let bytes = cache.get(key);
    if (bytes) {
      cache.delete(key);
      cache.set(key, bytes);
    } else {
      if (!pending.has(key)) pending.set(key, load(key));
      bytes = await pending.get(key);
    }
    if (req.aborted || res.destroyed) return true;
    if (!bytes) return false;
    // Ignore Range on this small representation. HEAD returns the same
    // transformed length and type as GET, never metadata from the original.
    res._logicalResponseBytes = req.method === "HEAD" ? 0 : bytes.length;
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Content-Length": String(bytes.length),
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    });
    res.end(req.method === "HEAD" ? undefined : bytes);
    return true;
  };
}
