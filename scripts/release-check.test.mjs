import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { reportFromTap } from "./release-check.mjs";
import { verifyBuildReports } from "./property-report.mjs";

const exec = promisify(execFile);
const revision = "a".repeat(40);
const tap = [
  ...Array.from({ length: 72 }, (_, i) => `ok ${i + 1} - X${i + 1} 测试属性`),
  ...Array.from({ length: 5 }, (_, i) => `ok ${73 + i} - 核对${i}`),
  "# seed=20270101 properties=72 generated=7200 fixed=199",
  "1..77", "# tests 77", "# suites 0", "# pass 77", "# fail 0", "# cancelled 0", "# skipped 0", "# todo 0",
].join("\n");

test("发版检查须有唯一完整报告，测试为零、过滤、重复、跳过或减少样例都不能放行", () => {
  const check = output => reportFromTap(output, revision, "source");
  assert.equal(check(tap).generated, 7200);
  for (const invalid of [
    "", tap + "\n" + tap, tap.replace("tests 77", "tests 0"), tap.replace("ok 1 - X1 ", "ok 1 - X2 "),
    tap.replace("ok 1 - X1 ", "ok 1 - "), tap.replace(/^ok 1 .*\n/, ""),
    tap.replace("7200", "7199"), tap.replace("199", "198"), tap.replace("20270101", "1"),
    tap.replace("pass 77", "pass 76"), tap.replace("fail 0", "fail 1"),
    tap.replace("cancelled 0", "cancelled 1"), tap.replace("todo 0", "todo 1"),
    tap.replace("skipped 0", "skipped 1"), tap.replace(/^# seed=.*$/m, ""),
  ]) assert.throws(() => check(invalid), /禁止发布/);
});

test("发布证据缺失、混用目标、提交不符时不得构建", () => {
  const manifest = { releaseRevision: revision, propertyTests: reportFromTap(tap, revision, "source") };
  const check = reportFromTap(tap, revision, "cloud-test");
  verifyBuildReports(manifest, check, revision, "cloud-test");
  assert.throws(() => verifyBuildReports(manifest, undefined, revision, "cloud-test"));
  assert.throws(() => verifyBuildReports({ releaseRevision: revision }, check, revision, "cloud-test"));
  assert.throws(() => verifyBuildReports(manifest, check, revision.slice(0, 12), "cloud-test"));
  assert.throws(() => verifyBuildReports(manifest, check, revision, "production"));
  assert.throws(() => verifyBuildReports(manifest, { ...check, checkedAt: "" }, revision, "cloud-test"));
  assert.throws(() => verifyBuildReports(manifest, { ...check, target: "mini-program" }, revision, "mini-program"));
});

test("直接调用打包脚本也执行属性测试，失败、空跑、未提交或跑到一半改动时没有候选产物", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "fishroom-gate-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, PATH: process.env.PATH, TMPDIR: tmpdir(), FISHROOM_PROPERTY_RUNS: "1",
    FISHROOM_PROPERTY_SEED: "0", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => exec("git", ["-c", "user.name=Tester", "-c", "user.email=test@example.invalid", ...args], { cwd, env });
  await mkdir(join(cwd, "scripts"));
  await mkdir(join(cwd, "tests"));
  for (const script of ["release-check.mjs", "property-report.mjs", "create-release.mjs"]) {
    await copyFile(new URL(script, import.meta.url), join(cwd, "scripts", script));
  }
  await git("init", "--quiet");
  const entry = join(cwd, "tests/history.properties.test.mjs");
  const fixture = async code => {
    await writeFile(entry, 'import test from "node:test";\n' + code);
    await git("add", ".");
    await git("commit", "--no-gpg-sign", "-qm", "case");
  };
  const blocked = async pattern => {
    await assert.rejects(exec(process.execPath, ["scripts/create-release.mjs", "candidate"], { cwd, env }),
      error => error.code === 1 && pattern.test(error.stderr) && !error.stdout);
    assert.equal(existsSync(join(cwd, "candidate")), false);
  };
  await fixture(`test("X01 故障", () => {
    if (process.env.FISHROOM_PROPERTY_RUNS === "100" && process.env.FISHROOM_PROPERTY_SEED === "20270101")
      throw new Error("固定种子和轮次未被环境降级");
  });`);
  await blocked(/固定种子和轮次未被环境降级/);
  await fixture('test.skip("被跳过", () => {});');
  await blocked(/完整、唯一/);
  await fixture('test("无属性", () => {});');
  await blocked(/完整、唯一/);
  await writeFile(entry, "");
  await blocked(/未提交/);
  await fixture(`import { writeFileSync } from "node:fs";
    for (let i = 1; i <= 72; i++) test("X" + i + " 示例", () => {});
    for (let i = 1; i <= 4; i++) test("检查" + i, () => {});
    test("核对", t => {
      t.diagnostic("seed=20270101 properties=72 generated=7200 fixed=199");
      writeFileSync("changed-during-test", "changed");
    });`);
  await blocked(/未提交/);
});

test("云测和生产的构建入口校验对应环境，受限上下文包含两份记录与检查脚本", async () => {
  const read = file => readFile(new URL("../deploy/" + file, import.meta.url), "utf8");
  for (const role of ["frontend", "backend", "database", "cloud-test/frontend", "cloud-test/backend", "cloud-test/triage"]) {
    const file = role + ".Dockerfile";
    const cloud = role.startsWith("cloud-test/");
    const arg = cloud && role !== "cloud-test/triage" ? "TEST_RELEASE_REVISION" : "RELEASE_REVISION";
    assert((await read(file)).includes('node /tmp/release/scripts/property-report.mjs "$' + arg + '" ' +
      (cloud ? "cloud-test" : "production")), file);
    if (role === "database" || role === "cloud-test/triage") {
      const path = cloud ? "/srv/triage" : "/checked/001-init.sql";
      assert((await read(file)).includes("node /tmp/release/deploy/prepare-image-sources.mjs " + path));
      if (cloud) assert((await read(file + ".dockerignore")).includes("!deploy/prepare-image-sources.mjs"));
    }
    if (!cloud) continue;
    const allowed = (await read(file + ".dockerignore")).split("\n");
    for (const item of ["RELEASE_MANIFEST.json", "RELEASE_CHECK.json", "scripts/property-report.mjs"]) {
      assert(allowed.includes("!" + item), role + " " + item);
    }
  }
});
