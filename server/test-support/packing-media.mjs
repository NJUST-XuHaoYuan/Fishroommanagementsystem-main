import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

// Concrete uploaded files for HTTP tests (not pretend URL strings).
export async function writePackingMedia(uploadDir, urls) {
  for (let index = 0; index < urls.length; index++) {
    const path = join(uploadDir, urls[index].replace(/^\/uploads\//, ""));
    await mkdir(dirname(path), { recursive: true });
    const bytes = /\.(mp4|mov)$/.test(path)
      ? Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(40, index + 1)])
      : Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, index + 1), Buffer.from([0xff, 0xd9])]);
    await writeFile(path, bytes);
  }
}
