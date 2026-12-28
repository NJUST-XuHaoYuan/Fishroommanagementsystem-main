import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { extname, join, normalize, resolve } from "node:path";
import { pipeline } from "node:stream";
import { createGzip } from "node:zlib";

const host = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 80);
const backendUrl = new URL(process.env.BACKEND_URL || "http://backend:8787");
const distDir = resolve("dist");

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

function accepts(req, encoding) {
  return String(req.headers["accept-encoding"] || "").toLowerCase().split(",").some(item => {
    const [name, ...parameters] = item.trim().split(";");
    return name.trim() === encoding && parameters.every(parameter => !/^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(parameter));
  });
}

function isCompressible(ext) {
  return [".html", ".js", ".css", ".svg", ".json", ".txt"].includes(ext);
}

function isCompressibleContentType(contentType = "") {
  return /(?:application\/json|text\/|javascript|xml)/i.test(String(contentType));
}

function proxyApi(req, res, url) {
  const target = backendUrl;
  const transport = target.protocol === "https:" ? httpsRequest : httpRequest;
  let upstreamResponse;
  const cancelUpstream = () => {
    upstreamResponse?.destroy();
    proxyReq.destroy();
  };
  const proxyReq = transport(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: `${url.pathname}${url.search}`,
      headers: {
        ...req.headers,
        host: target.host,
        // Compress a large JSON response before it crosses the container
        // network. Media and byte ranges retain the original representation.
        "accept-encoding": !req.headers.range && url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/media/")
          ? req.headers["accept-encoding"] || "identity" : "identity",
      },
    },
    (proxyRes) => {
      upstreamResponse = proxyRes;
      if (res.destroyed) { cancelUpstream(); return; }
      const headers = { ...proxyRes.headers };
      const shouldGzip =
        accepts(req, "gzip") &&
        !req.headers.range && !headers["content-range"] && !headers["x-response-bytes"] &&
        !headers["content-encoding"] &&
        isCompressibleContentType(headers["content-type"]);

      if (shouldGzip) {
        delete headers["content-length"];
        headers["content-encoding"] = "gzip";
        headers.vary = headers.vary
          ? `${headers.vary}, Accept-Encoding`
          : "Accept-Encoding";
      }

      res.writeHead(proxyRes.statusCode || 502, headers);
      const responseStreams = shouldGzip ? [proxyRes, createGzip(), res] : [proxyRes, res];
      // pipeline handles an upstream truncation for media as well as JSON, and
      // propagates a closed viewer connection back through the backend to COS.
      pipeline(...responseStreams, (error) => {
        if (!error) return;
        cancelUpstream();
        if (!res.destroyed) res.destroy(error);
      });
    }
  );

  proxyReq.on("error", (error) => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) { res.destroy(error); return; }
    send(res, 502, "Backend proxy error");
  });
  req.once("aborted", cancelUpstream);
  req.once("error", cancelUpstream);
  res.once("close", () => {
    if (!res.writableFinished) cancelUpstream();
    req.removeListener("aborted", cancelUpstream);
  });

  req.pipe(proxyReq);
}

async function serveStatic(req, res, url) {
  let requested;
  try { requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname); }
  catch { return send(res, 400, "Invalid path"); }
  const candidate = normalize(join(distDir, requested));
  if (!candidate.startsWith(`${distDir}/`) || requested.includes("\0")) return send(res, 404, "Static file not found");
  const asset = requested.startsWith("/assets/") && candidate.startsWith(join(distDir, "assets") + "/");
  let finalPath = candidate;

  try {
    let fileStat = await stat(finalPath).catch(() => null);
    // Never cache the SPA shell as a missing JS chunk after a release.
    if (!fileStat && !asset) {
      finalPath = join(distDir, "index.html");
      fileStat = await stat(finalPath);
    }
    if (!fileStat) return send(res, 404, "Static file not found");
    if (!fileStat.isFile()) throw new Error("Not a file");
    const ext = extname(finalPath);
    const headers = {
      "Content-Type": mimeTypes[ext] || "application/octet-stream",
    };
    if (asset && ext !== ".html") {
      headers["Cache-Control"] = "public, max-age=31536000, immutable";
    } else if (ext === ".html") {
      headers["Cache-Control"] = "no-cache";
    }
    if (isCompressible(ext)) headers.Vary = "Accept-Encoding";
    // Build-time compression is only used for content-hashed Vite files.
    if (asset && /-[\w-]{8,}\.(js|css)$/.test(candidate)) {
      for (const [encoding, suffix] of [["br", ".br"], ["gzip", ".gz"]]) {
        if (!accepts(req, encoding)) continue;
        const compressed = await stat(candidate + suffix).catch(() => null);
        if (!compressed?.isFile()) continue;
        res.writeHead(200, { ...headers, "Content-Encoding": encoding, "Content-Length": compressed.size });
        pipeline(createReadStream(candidate + suffix), res, error => { if (error && !res.destroyed) res.destroy(error); });
        return;
      }
    }
    if (accepts(req, "gzip") && isCompressible(ext)) {
      res.writeHead(200, {
        ...headers,
        "Content-Encoding": "gzip",
        "Vary": "Accept-Encoding",
      });
      pipeline(createReadStream(finalPath), createGzip(), res, (error) => {
        if (error && !res.destroyed) res.destroy(error);
      });
      return;
    }
    res.writeHead(200, { ...headers, "Content-Length": fileStat.size });
    pipeline(createReadStream(finalPath), res, error => { if (error && !res.destroyed) res.destroy(error); });
  } catch {
    send(res, 404, "Static file not found");
  }
}

const server = createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  try {
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/uploads/")) {
      return proxyApi(req, res, url);
    }
    await serveStatic(req, res, url);
  } catch {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) send(res, 400, "Invalid request");
  }
});

server.listen(port, host, () => {
  console.log(`Fishroom frontend: http://${host}:${server.address().port}`);
  console.log("API proxy ready");
});
