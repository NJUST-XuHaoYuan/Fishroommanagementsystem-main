// Only for the root-owned source copies inside the image. tar extraction on a
// private host can yield 0600/0700, which node and postgres cannot read.
import { chmodSync, lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function prepareImageSources(path) {
  const stat = lstatSync(path);
  if (stat.isFile()) return chmodSync(path, 0o644);
  if (!stat.isDirectory()) throw new Error("镜像源码只允许普通文件和目录");
  chmodSync(path, 0o755);
  for (const entry of readdirSync(path)) prepareImageSources(join(path, entry));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const path = process.argv[2];
  if (!["/srv/triage", "/checked/001-init.sql"].includes(path)) throw new Error("只处理镜像中的指定源码");
  prepareImageSources(path);
}
