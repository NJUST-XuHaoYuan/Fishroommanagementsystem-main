import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { assertPropertyReport, releaseRuns, releaseSeed } from "./property-report.mjs";

const exec = promisify(execFile);
const cwd = fileURLToPath(new URL("../", import.meta.url));

async function cleanRevision(expected) {
  const git = async (...args) => (await exec("git", args, { cwd })).stdout.trim();
  const revision = await git("rev-parse", "HEAD");
  if (expected !== undefined && expected !== revision) throw new Error("当前提交与待发版本不一致，禁止发布");
  if (await git("status", "--porcelain", "--untracked-files=all")) {
    throw new Error("工作区存在未提交改动，禁止发布");
  }
  return revision;
}

// A skipped/todo/filtered or empty node:test run can exit 0. Require one complete
// TAP summary and match it against the suite's own counts of successful cases.
export function reportFromTap(tap, revision, target) {
  const once = pattern => {
    const matches = [...tap.matchAll(pattern)];
    if (matches.length !== 1) throw new Error("缺少完整、唯一的属性测试报告，禁止发布");
    return matches[0].slice(1).map(Number);
  };
  const [seed, properties, generated, fixed] =
    once(/^# seed=(\d+) properties=(\d+) generated=(\d+) fixed=(\d+)$/gm);
  const [tests, pass, fail, cancelled, skipped, todo] =
    once(/^# tests (\d+)\n# suites 0\n# pass (\d+)\n# fail (\d+)\n# cancelled (\d+)\n# skipped (\d+)\n# todo (\d+)$/gm);
  const ids = [...tap.matchAll(/^ok \d+ - ([A-Z]+\d+) /gm)].map(match => match[1]);
  if (ids.length !== properties || new Set(ids).size !== properties ||
      [...tap.matchAll(/^ok \d+ - /gm)].length !== tests) {
    throw new Error("实际执行数量与属性清单不一致，禁止发布");
  }
  const report = {
    revision, target, checkedAt: new Date().toISOString(), status: "passed",
    seed, properties, generated, fixed, tests, pass, fail, cancelled, skipped, todo,
  };
  assertPropertyReport(report, revision, target);
  return report;
}

export async function runReleaseCheck(target = "source", expected) {
  const revision = await cleanRevision(expected);
  process.stderr.write(`开始发版属性测试 ${target} ${revision}\n`);
  let stdout;
  try {
    // Do not inherit NODE_OPTIONS, test filters, short exploratory runs or service credentials.
    const { HOME, PATH, TMPDIR, LANG } = process.env;
    ({ stdout } = await exec(process.execPath, [
      "--test", "--test-reporter=tap", "tests/history.properties.test.mjs",
    ], {
      cwd, timeout: 120_000, maxBuffer: 8 * 1024 * 1024,
      env: { HOME, PATH, TMPDIR, LANG, TZ: "Asia/Shanghai",
        FISHROOM_PROPERTY_SEED: String(releaseSeed), FISHROOM_PROPERTY_RUNS: String(releaseRuns) },
    }));
  } catch (error) {
    const output = error.stdout || "";
    const start = output.search(/^not ok /m);
    const detail = start < 0 ? output.slice(-3000) : output.slice(start, start + 4000);
    throw new Error(["发版属性测试失败或中断，禁止发布", detail, error.stderr || error.message].join("\n"));
  }
  const report = reportFromTap(stdout.replaceAll("\r\n", "\n"), revision, target);
  await cleanRevision(revision);
  process.stderr.write(`属性测试通过 ${report.properties} 条，固定 ${report.fixed} 组，随机 ${report.generated} 组\n`);
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || !["cloud-test", "production", "mini-program"].includes(args[0]))) {
    throw new Error("用法：pnpm release:check [cloud-test|production|mini-program 完整提交号]");
  }
  const report = await runReleaseCheck(...args);
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  });
}
