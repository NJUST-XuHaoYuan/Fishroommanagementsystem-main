// Offline only. Input is a private directory of already validated catalog JPEGs
// named sha256(imageUrl).jpg. Never point this at the uploads tree.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createEncoder, decodeRgb } from "../server/fish-atlas-vision.mjs";

const [images, runtime, destination] = process.argv.slice(2);
if (!images || !runtime || !destination) throw Error("Supply catalog JPEG directory, verified runtime directory and new vector file.");
const names = (await readdir(images)).filter(n => /^[a-f0-9]{64}\.jpg$/.test(n)).sort();
if (!names.length || names.length > 5000) throw Error("Invalid atlas size");
const encoder = await createEncoder(runtime);
const records = [];
try {
  for (const file of names) {
    const input = await readFile(join(images, file));
    const data = await encoder.encode(await decodeRgb(input));
    const vector = Buffer.alloc(384*4);
    data.forEach((value,i) => vector.writeFloatLE(value,i*4));
    records.push(Buffer.from(file.slice(0,64),"hex"), vector);
    if (records.length % 200 === 0) console.log("Encoded", records.length / 2);
  }
  await writeFile(destination, Buffer.concat(records), { flag: "wx", mode: 0o600 });
  console.log("Indexed", names.length, "catalog images");
} finally { await encoder.close(); }
