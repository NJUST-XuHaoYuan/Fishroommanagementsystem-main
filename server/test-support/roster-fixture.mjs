import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { stockPricingFixture, PRICING_TEST_PASSWORD } from "./stock-pricing-fixture.mjs";
import { scheduleCalendar } from "../schedule-calendar.mjs";

const run = promisify(execFile), sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function startRosterFixture(t, customize, clock, { records = false, trialSocket, triageSocket, galleryRuntime, galleryMirror } = {}) {
  const tag = `fishroom-roster-qa-${randomUUID().slice(0, 12)}`, password = randomUUID();
  const applicationName = `${tag}-api`, uploadDir = await mkdtemp(join(tmpdir(), "fishroom-roster-qa-"));
  let created = false, pool, child, output = "";
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit"), timer = setTimeout(() => child.kill("SIGKILL"), 3000);
      child.kill("SIGTERM"); await exited; clearTimeout(timer);
    }
    await pool?.end();
    if (created) await run("docker", ["rm", "-f", tag]);
    await rm(uploadDir, { recursive: true, force: true });
  });
  await run("docker", ["run", "--detach", "--rm", "--name", tag, "--tmpfs", "/var/lib/postgresql/data", "-e", `POSTGRES_PASSWORD=${password}`,
    "-e", "POSTGRES_USER=qa", "-e", "POSTGRES_DB=fishroom_roster_qa", "-p", "127.0.0.1::5432", "postgres:16-alpine"]); created = true;
  const published = (await run("docker", ["port", tag, "5432/tcp"])).stdout.trim();
  assert.match(published, /^127\.0\.0\.1:\d+$/);
  const connection = new URL(`postgresql://qa:${password}@${published}/fishroom_roster_qa`);
  connection.searchParams.set("application_name", `${tag}-fixture`);
  pool = new pg.Pool({ connectionString: connection.href, max: 5, connectionTimeoutMillis: 2000 });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) { try { await pool.query("SELECT 1"); ready = true; break; } catch { await sleep(100); } }
  assert.equal(ready, true, "isolated PostgreSQL must start");
  const fixture = structuredClone(stockPricingFixture.state);
  const { nextWeek } = scheduleCalendar(null,clock);
  const names = ["管理员", "小林", "小夏", "阿海", "小云", "小周", "小羽", "李明", "小孙", "陈晓", "小蔡", "小青", "阿成", "小梅"];
  fixture.personnel = names.map((name, index) => ({
    ...fixture.personnel[index ? 1 : 0], name, username: "member" + index, id: "p" + index,
    siteIds: index < 7 ? ["nanjing"] : index < 13 ? ["jiangyin"] : ["nanjing", "jiangyin"],
    accessRole: index === 0 ? "admin" : index === 2 ? "finance" : "staff",
    phone: "PRIVATE_PHONE", notes: "PRIVATE_NOTES",
  }));
  fixture.orders = [{...fixture.orders[0], id: "o", plannedShipDate: nextWeek,
    orderNo: "DO_NOT_EXPOSE", status: "confirmed", siteId: "nanjing", source: "私域线上",
    items: ["follower","PRIVATE_JY_FOLLOWER", "sent"].map(stockItemId => ({ stockItemId, productId: "price-product", price: 80 })) }];
  fixture.shipments = [{ id: "s", orderId: "o", status: "shipped", itemStockIds: ["sent"], shipMethod: "express" }];
  customize?.(fixture);
  await pool.query("CREATE TABLE app_state (id text PRIMARY KEY, data jsonb NOT NULL, revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("INSERT INTO app_state(id,data) VALUES ('main',$1::jsonb)", [JSON.stringify(fixture)]);
  if (records) {
    await pool.query(await readFile(new URL("../../deploy/bio-storage/migrate.sql", import.meta.url), "utf8"));
  }
  const socket = createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  connection.searchParams.set("application_name", applicationName);
  // Pin only the isolated child to an open choice window. The test suite
  // must still exercise self-service when run on a real Saturday or Sunday.
  const options = [];
  if (clock !== undefined) {
    assert.ok(Number.isSafeInteger(clock));
    const code = `const real = Date.now; const delta = ${clock} - real(); Date.now = () => real() + delta;`;
    options.push("--import","data:text/javascript," + encodeURIComponent(code));
  }
  child = spawn(process.execPath, [...options,fileURLToPath(new URL("../local-server.mjs", import.meta.url))], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: "test", HOST: "127.0.0.1", PORT: String(port),
      DATABASE_URL: connection.href, AUTH_SESSION_SECRET: "isolated-roster-integration-secret-long-enough", UPLOAD_DIR: uploadDir,
      ...(triageSocket ? { FISHROOM_TRIAGE_TEST_SOCKET: triageSocket } : {}),
      ...(galleryRuntime ? { FISHROOM_GALLERY_TEST_RUNTIME: galleryRuntime } : {}),
      ...(galleryMirror ? { FISHROOM_GALLERY_TEST_MIRROR: galleryMirror } : {}),
      ...(trialSocket ? { FISHROOM_TRIAL_TEST_SOCKET: trialSocket } : {}),
      ...(records ? { FISHROOM_BIO_STORAGE: "records" } : {}),
      FISHROOM_DISABLE_BACKGROUND_TASKS: "true", TRANSCODE_VIDEO_UPLOADS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
  child.stdout.on("data", data => { output += data; }); child.stderr.on("data", data => { output += data; });
  for (let attempt = 0; attempt < 100 && !output.includes("Local Fishroom API/static server:"); attempt++) { assert.equal(child.exitCode, null, output); await sleep(50); }
  assert.match(output, /Local Fishroom API\/static server:/);
  const base = `http://127.0.0.1:${port}`;
  const request = async (path, token, body) => {
    const response = await fetch(base + path, { method: body ? "POST" : "GET",
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control") };
  };
  const login = async index => {
    const result = await request("/api/auth/login", "", { username: "member" + index, password: PRICING_TEST_PASSWORD });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.token;
  };
  return { pool, request, login, base, logs: () => output };
}
