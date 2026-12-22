import assert from "node:assert/strict";
import test from "node:test";
import { createPublicPhotoPreviewHandler, isPublicPhotoPreviewKey } from "./public-photo-preview.mjs";

const key = n => "fishroom/original/images/" + String(n).padStart(24, "a") + ".jpg";
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x01, 0xff, 0xd9]);
const image = (body = jpeg, headers = {}) =>
  new Response(body, { headers: { "Content-Type": "image/jpeg", ...headers } });
const handler = (fetchImpl, options) =>
  createPublicPhotoPreviewHandler({ getSignedUrl: name => name, fetchImpl, ...options });

async function request(serve, name, method = "GET", cache = "public, max-age=20") {
  const res = {
    writeHead(status, headers) { Object.assign(this, { status, headers }); },
    end(body) { this.body = body; },
  };
  const handled = await serve({ method, headers: { range: "bytes=1-2" } }, res, name, cache);
  if (!handled) assert.equal(res.status, undefined, "fallback must still be able to send the original");
  return { ...res, handled };
}

test("only content-addressed original photos are eligible", async () => {
  for (const ext of ["jpg", "jpeg", "png", "webp", "heic", "HEIF"]) {
    assert.ok(isPublicPhotoPreviewKey(key(1).slice(9, -3) + ext));
    assert.ok(isPublicPhotoPreviewKey("nested/" + key(1).slice(0, -3) + ext));
  }
  let calls = 0;
  const serve = handler(() => { calls++; return image(); });
  for (const name of [null, "auto/images/test.jpg", key("Z"), key(1) + "?url=other",
    key(1).replace("/original/", "/not-original/"), key(1).replace("images", "videos"),
    "../" + key(1), key(1).slice(0, -5) + ".jpg", key(1).replace(".jpg", ".gif")]) {
    assert.equal((await request(serve, name)).handled, false);
  }
  assert.equal((await request(serve, key(1), "POST")).handled, false);
  assert.equal(calls, 0);
});

test("coalesces GET and HEAD, ignores Range, reapplies each caller's token lifetime", async () => {
  const calls = [];
  const serve = handler((url, options) => { calls.push({ url, options }); return image(); });
  const [head, get] = await Promise.all([
    request(serve, key(1), "HEAD"), request(serve, key(1), "GET", "public, max-age=7"),
  ]);
  assert.equal(head.status, 200);
  assert.equal(head.body, undefined);
  assert.equal(head.headers["Content-Length"], String(jpeg.length));
  assert.equal(head.headers["Cache-Control"], "public, max-age=20");
  assert.equal(get.status, 200);
  assert.equal(get.headers["Content-Type"], "image/jpeg");
  assert.equal(get.headers["Cache-Control"], "public, max-age=7");
  assert.deepEqual(get.body, jpeg);
  const cached = await request(serve, key(1), "GET", "public, max-age=1");
  assert.equal(cached.headers["Cache-Control"], "public, max-age=1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(calls[0].options.headers.Range, undefined);
});

test("fallback for invalid, incomplete or over-limit COS results never poisons the cache", async () => {
  const invalid = [
    () => new Response(null, { status: 503 }),
    () => image(jpeg, { "Content-Type": "text/html" }),
    () => image(jpeg, { "Content-Encoding": "gzip" }),
    () => image(jpeg, { "Content-Length": String(jpeg.length + 1) }),
    () => image(jpeg, { "Content-Length": "524289" }),
    () => image(new Uint8Array(524289)),
    () => image("not jpeg"), () => image(jpeg.subarray(0, -1)),
    () => { throw new Error("unavailable"); },
  ];
  for (const fail of invalid) {
    let calls = 0;
    const serve = handler(() => ++calls === 1 ? fail() : image());
    assert.equal((await request(serve, key(2))).handled, false);
    assert.deepEqual((await request(serve, key(2))).body, jpeg);
  }
});

test("both byte and entry budgets evict the least recently used image", async () => {
  for (const options of [{ maxEntries: 2 }, { maxCacheBytes: 2 * jpeg.length }]) {
    const fetched = [];
    const serve = handler(url => { fetched.push(url); return image(); }, options);
    for (const id of [1, 2, 1, 3, 1, 2]) await request(serve, key(id));
    assert.deepEqual(fetched, [1, 2, 3, 2].map(key));
  }
});

test("deadline releases a full limiter even if signing or the response body stalls", async () => {
  let calls = 0;
  const serve = handler(() => {
    if (calls === 2) return image(new ReadableStream({ start() {} }));
    return image();
  }, {
    getSignedUrl: name => ++calls === 1 ? new Promise(() => {}) : name,
    timeoutMs: 40, concurrency: 1, maxPending: 0,
  });
  const first = request(serve, key(1));
  assert.equal((await request(serve, key(2))).handled, false);
  assert.equal(await first.then(result => result.handled), false);
  assert.equal((await request(serve, key(1))).handled, false);
  assert.deepEqual((await request(serve, key(1))).body, jpeg);
  assert.equal(calls, 3);
});
