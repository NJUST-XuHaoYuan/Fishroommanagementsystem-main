// Also runs inside the release image builds. Keep this file dependency-free.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const releaseSeed = 20270101;
export const releaseRuns = 100;
const targets = new Set(["source", "cloud-test", "production", "mini-program"]);

export function assertPropertyReport(report, revision, target) {
  if (typeof revision !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) ||
      report?.revision !== revision || !targets.has(target) || report.target !== target) {
    throw new Error("属性测试记录与发布提交或目标不一致");
  }
  const { status, seed, properties, generated, fixed, tests, pass, fail, skipped, cancelled, todo, checkedAt } = report;
  // Floors protect the original regression set without limiting later additions.
  if (status !== "passed" || seed !== releaseSeed ||
      ![properties, generated, fixed, tests].every(Number.isSafeInteger) ||
      properties < 71 || generated !== properties * releaseRuns || fixed < 196 ||
      tests < properties + 5 || pass !== tests || fail !== 0 || skipped !== 0 || cancelled !== 0 || todo !== 0 ||
      typeof checkedAt !== "string" || !Number.isFinite(Date.parse(checkedAt))) {
    throw new Error("属性测试未完整通过，禁止发布");
  }
}

export function verifyBuildReports(manifest, check, revision, target) {
  if (!["cloud-test", "production"].includes(target) || manifest?.releaseRevision !== revision) {
    throw new Error("发布清单与构建版本或环境不一致");
  }
  assertPropertyReport(manifest.propertyTests, revision, "source");
  assertPropertyReport(check, revision, target);
  for (const key of ["properties", "generated", "fixed", "tests"]) {
    if (check[key] !== manifest.propertyTests[key]) throw new Error("两次属性测试范围不一致");
  }
  if (Date.parse(check.checkedAt) < Date.parse(manifest.propertyTests.checkedAt)) {
    throw new Error("必须在打包后为目标环境重新运行属性测试");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const read = name => JSON.parse(readFileSync(new URL("../" + name, import.meta.url), "utf8"));
  verifyBuildReports(read("RELEASE_MANIFEST.json"), read("RELEASE_CHECK.json"), process.argv[2], process.argv[3]);
}
