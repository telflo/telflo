import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TestRun } from "@telflo/client";
import { deleteCredentials, saveCredentials } from "@telflo/login";
import { refusal, useFakeApi } from "../../tests/fake-api.js";
import { runCli, type CliRun } from "../../tests/run-cli.js";
import { setTestRunClock } from "../ops/test-runs.js";
import { NOT_A_REPOSITORY_MESSAGE } from "../test-files/git.js";
import {
  CHOOSE_WHAT_TO_TEST_MESSAGE,
  MULTI_TEST_TARGET_MESSAGE,
  NO_TEST_MATCHES_MESSAGE,
  NOTHING_TO_TEST_LINE,
  ONE_SELECTION_MESSAGE,
  OUTPUT_FOLDER_MESSAGE,
  SINGLE_FILE_FLAGS_MESSAGE,
  TESTING_ALL_LINE,
} from "./test.js";

/*
 * telflo test over test files: named, by change, or all, in a temporary Git
 * repository, against a fake TelfloApi on an instant clock. Today's
 * single-file flags are test.test.ts's.
 */

const SERVER = "https://telflo.example";
const STANDARD = JSON.stringify({ format: 1, collectorVersion: "0.147.0", configurationId: "" });
const ORGANIZATION = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";

const fake = useFakeApi();
const startedIn = process.cwd();
let root: string;
let token: string;

function git(...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: root });
}

function write(path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

function testFile(name: string): string {
  return `name: ${name}\nsignal: logs\npipeline: logs/in\nsample_text: '${name}-sample'\nrules:\n  - context: log\n    quantifier: any\n    condition: "true"\n`;
}

function run(id: string, status: TestRun["status"]): TestRun {
  return {
    id,
    status,
    success: status === "succeeded",
    signal: "logs",
    pipeline: "logs/in",
    durationMs: 10,
    collectorVersion: "0.147.0",
    distribution: "otelcol-contrib",
    validationResults: [{ id: "r1", position: 1, name: "", passed: status === "succeeded", error: null, advisory: null, detail: null }],
    mutations: null,
    compatibility: null,
    errorMessage: null,
    createdAt: "2026-12-07T00:00:00.000Z",
  };
}

function serverAnswers(status: TestRun["status"] = "succeeded"): void {
  let next = 0;
  fake.api.validation.validate.mockResolvedValue({ valid: true, errors: [], collectorVersion: "0.147.0" });
  fake.api.ottl.lint.mockResolvedValue({ valid: true, items: [], skipped: [], checked: 1, ottlVersion: null });
  fake.api.testRuns.queue.mockImplementation(async () => ({ id: `run-${++next}`, status: "queued" }));
  fake.api.testRuns.get.mockImplementation(async (id: string) => run(id, status));
}

function queuedSamples(): string[] {
  return fake.api.testRuns.queue.mock.calls.map(([body]) => (body as { sample: string }).sample).sort();
}

async function cli(args: readonly string[], options?: Parameters<typeof runCli>[1]): Promise<CliRun> {
  const ran = await runCli(args, options);
  expect([ran.stdout, ran.stderr].some((text) => text.includes(token))).toBe(false);
  return ran;
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "telflo-cli-test-files-")));
  token = `tf_${randomBytes(32).toString("base64url")}`;
  deleteCredentials();
  saveCredentials({ version: 1, server: SERVER, token, kind: "person", tokenName: "laptop", organizationId: ORGANIZATION });
  setTestRunClock({ now: () => 0, sleep: () => Promise.resolve() });
  // Two configs, committed on main; work happens on a branch.
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  write("configs/logs/config.yaml", "receivers: {logs: {}}\n");
  write("configs/logs/telflo.json", STANDARD);
  write("configs/logs/tests/pii.test.yaml", testFile("pii"));
  write("configs/traces/config.yaml", "receivers: {traces: {}}\n");
  write("configs/traces/telflo.json", STANDARD);
  write("configs/traces/tests/sampling.test.yaml", testFile("sampling"));
  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("switch", "-q", "-c", "feature");
  process.chdir(root);
});

afterEach(() => {
  process.chdir(startedIn);
  setTestRunClock();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("telflo test: choosing what runs", () => {
  it("with no selection it names the three ways", async () => {
    const result = await cli(["test"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${CHOOSE_WHAT_TO_TEST_MESSAGE}\n`);
    expect(fake.clients).toEqual([]);
  });

  it("refuses two selections", async () => {
    const result = await cli(["test", "--all", "--changed-since", "main"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${ONE_SELECTION_MESSAGE}\n`);
  });

  it("-f with two files is a usage error", async () => {
    const result = await cli(["test", "configs/logs/tests/pii.test.yaml", "configs/traces/tests/sampling.test.yaml", "-f", "configs/logs/config.yaml"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${SINGLE_FILE_FLAGS_MESSAGE}\n`);
  });

  it("-f with --all is a usage error", async () => {
    const result = await cli(["test", "--all", "-f", "configs/logs/config.yaml"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${SINGLE_FILE_FLAGS_MESSAGE}\n`);
  });

  it("-f with a multi-test file is a usage error", async () => {
    write("configs/logs/tests/m.test.yaml", "tests:\n  - name: a\n    rules: []\n");
    const result = await cli(["test", "configs/logs/tests/m.test.yaml", "-f", "configs/logs/config.yaml"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${MULTI_TEST_TARGET_MESSAGE}\n`);
    expect(MULTI_TEST_TARGET_MESSAGE).not.toContain("config:");
  });

  it("--changed-since outside a repository is a usage error", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "telflo-cli-no-repo-")));
    process.chdir(outside);
    try {
      const result = await cli(["test", "--changed-since", "main"]);
      expect(result.code).toBe(2);
      expect(result.stderr).toBe(`error: ${NOT_A_REPOSITORY_MESSAGE}\n`);
    } finally {
      process.chdir(root);
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("--output naming a file is a usage error when test files run", async () => {
    write("out.txt", "x");
    const result = await cli(["test", "--all", "--output", "out.txt"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${OUTPUT_FOLDER_MESSAGE}\n`);
  });
});

describe("telflo test: running test files", () => {
  it("runs the named test files through their config: lines", async () => {
    serverAnswers();
    const result = await cli(["test", "configs/logs/tests/pii.test.yaml"]);
    expect(result.code).toBe(0);
    expect(fake.api.validation.validate).toHaveBeenCalledWith({ yaml: "receivers: {logs: {}}\n", collectorVersion: "0.147.0" });
    expect(fake.api.testRuns.queue.mock.calls[0]![0]).toMatchObject({ yaml: "receivers: {logs: {}}\n", sample: "pii-sample" });
    expect(result.stdout).toContain("configs/logs/config.yaml (collector 0.147.0)");
    expect(result.stdout).toContain("  PASS  pii  configs/logs/tests/pii.test.yaml");
  });

  it("named test files run even where Git refuses the repository", async () => {
    serverAnswers();
    writeFileSync(join(root, ".git", "config"), "[core\nbroken\n");
    const result = await cli(["test", "configs/logs/tests/pii.test.yaml"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("  PASS  pii  configs/logs/tests/pii.test.yaml");
  });

  it("--spec names a test file too", async () => {
    serverAnswers();
    const result = await cli(["test", "--spec", "configs/logs/tests/pii.test.yaml"]);
    expect(result.code).toBe(0);
    expect(queuedSamples()).toEqual(["pii-sample"]);
  });

  it("shows paths from the repo's root when run from a subfolder", async () => {
    serverAnswers();
    process.chdir(join(root, "configs", "logs"));
    const result = await cli(["test", "tests/pii.test.yaml"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("  PASS  pii  configs/logs/tests/pii.test.yaml");
  });

  it("--specs-from - reads paths from stdin", async () => {
    serverAnswers();
    const result = await cli(["test", "--specs-from", "-"], { input: "configs/logs/tests/pii.test.yaml\n\nconfigs/traces/tests/sampling.test.yaml\n" });
    expect(result.code).toBe(0);
    expect(queuedSamples()).toEqual(["pii-sample", "sampling-sample"]);
  });

  it("--all runs every test file in the repo", async () => {
    serverAnswers();
    const result = await cli(["test", "--all"]);
    expect(result.code).toBe(0);
    expect(queuedSamples()).toEqual(["pii-sample", "sampling-sample"]);
  });

  it("--changed-since main runs only the tests a change selects", async () => {
    serverAnswers();
    write("configs/logs/config.yaml", "receivers: {logs: {edited: true}}\n");
    write("helm/values.yaml", "a: 1\n");
    const result = await cli(["test", "--changed-since", "main"]);
    expect(result.code).toBe(0);
    expect(queuedSamples()).toEqual(["pii-sample"]);
    expect(result.stdout).toContain("helm/values.yaml: no test configuration found");
  });

  it("TELFLO_TEST_ALL=true turns --changed-since into a full run", async () => {
    serverAnswers();
    vi.stubEnv("TELFLO_TEST_ALL", "true");
    const result = await cli(["test", "--changed-since", "main"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toContain(TESTING_ALL_LINE);
    expect(queuedSamples()).toEqual(["pii-sample", "sampling-sample"]);
  });

  it("nothing selected prints NOTHING_TO_TEST_LINE and exits 0 without logging in", async () => {
    deleteCredentials();
    const result = await cli(["test", "--changed-since", "main"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${NOTHING_TO_TEST_LINE}\n`);
    expect(fake.clients).toEqual([]);
  });

  it("a named test file whose folder above has no config fails, saying so", async () => {
    write("loose/tests/x.test.yaml", testFile("loose"));
    const result = await cli(["test", "loose/tests/x.test.yaml"]);
    expect(result.code).toBe(4);
    expect(result.stdout).toContain("loose/tests/x.test.yaml: config not found: loose/config.yaml");
  });

  it("--all validates a config that has no tests", async () => {
    serverAnswers();
    write("configs/bare/config.yaml", "receivers: {bare: {}}\n");
    write("configs/bare/telflo.json", STANDARD);
    const result = await cli(["test", "--all"]);
    expect(result.code).toBe(0);
    expect(fake.api.validation.validate).toHaveBeenCalledWith({ yaml: "receivers: {bare: {}}\n", collectorVersion: "0.147.0" });
    expect(queuedSamples()).toEqual(["pii-sample", "sampling-sample"]);
    expect(result.stdout).toContain("configs/bare/config.yaml (collector 0.147.0)");
  });

  it("--changed-since runs one changed test file, not its config's others", async () => {
    serverAnswers();
    // On main, so it isn't the branch's change.
    git("switch", "-q", "main");
    write("configs/logs/tests/other.test.yaml", testFile("other"));
    git("add", ".");
    git("commit", "-q", "-m", "other");
    git("switch", "-q", "feature");
    git("rebase", "-q", "main");
    write("configs/logs/tests/pii.test.yaml", testFile("pii").replace("'pii-sample'", "'pii-edited'"));
    const result = await cli(["test", "--changed-since", "main"]);
    expect(result.code).toBe(0);
    expect(queuedSamples()).toEqual(["pii-edited"]);
  });

  it("nothing selected still lists changed YAML no test file points to", async () => {
    deleteCredentials();
    write("helm/values.yaml", "a: 1\n");
    const result = await cli(["test", "--changed-since", "main"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(`${NOTHING_TO_TEST_LINE}\nhelm/values.yaml: no test configuration found\n`);
  });

  it("a --filter that matches no test is a usage error, not a pass", async () => {
    serverAnswers();
    const result = await cli(["test", "--all", "--filter", "no-such-test"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${NO_TEST_MATCHES_MESSAGE("no-such-test")}\n`);
    expect(fake.api.testRuns.queue).not.toHaveBeenCalled();
  });

  it("a failed rule exits 4", async () => {
    serverAnswers("validation_failed");
    const result = await cli(["test", "configs/logs/tests/pii.test.yaml"]);
    expect(result.code).toBe(4);
    expect(result.stdout).toContain("  FAIL  pii");
  });

  it("a test not checked exits 1", async () => {
    serverAnswers();
    fake.api.testRuns.queue.mockRejectedValue(refusal(503, "testing_unavailable", "Testing is unavailable."));
    const result = await cli(["test", "configs/logs/tests/pii.test.yaml"]);
    expect(result.code).toBe(1);
  });

  it("--json writes one document", async () => {
    serverAnswers();
    const result = await cli(["--json", "test", "--all"]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe("");
    const document = JSON.parse(result.stdout) as { selection: unknown; summary: { tests: number; passed: number } };
    expect(document.selection).toEqual({ mode: "all" });
    expect(document.summary).toMatchObject({ tests: 2, passed: 2 });
  });
});
