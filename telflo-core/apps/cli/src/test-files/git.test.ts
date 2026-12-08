import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ExitError } from "../output.js";
import { changesSince, gitRoot, listFiles, SHALLOW_HISTORY_MESSAGE, UNKNOWN_REF_MESSAGE } from "./git.js";

/* The Git a repo's test run needs, against real temporary repositories. */

let dir: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function write(root: string, path: string, text = "x\n"): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** A repo on `main` with one commit of `base.yaml`. */
function repo(): string {
  const root = join(dir, "repo");
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  write(root, "base.yaml");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "base");
  return root;
}

async function refusal(promise: Promise<unknown>): Promise<ExitError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(ExitError);
  return error as ExitError;
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "telflo-cli-git-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("gitRoot", () => {
  it("finds the root from a subfolder", async () => {
    const root = repo();
    mkdirSync(join(root, "a", "b"), { recursive: true });
    expect(await gitRoot(join(root, "a", "b"))).toBe(root);
  });

  it("answers null outside a repository", async () => {
    expect(await gitRoot(dir)).toBeNull();
  });

  it("says what Git refused when a repository can't be read", async () => {
    const root = repo();
    writeFileSync(join(root, ".git", "config"), "[core\nbroken\n");
    const error = await refusal(gitRoot(root));
    expect(error.exitCode).toBe(2);
    expect(error.message).toMatch(/^Git couldn't read the repository: .*bad config/);
  });
});

describe("listFiles", () => {
  it("lists tracked and untracked files but not ignored or deleted ones", async () => {
    const root = repo();
    write(root, ".gitignore", "ignored.yaml\n");
    write(root, "gone.yaml");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "more");
    unlinkSync(join(root, "gone.yaml"));
    write(root, "ignored.yaml");
    write(root, "sub/new.yaml");
    expect((await listFiles(root)).sort()).toEqual([".gitignore", "base.yaml", "sub/new.yaml"]);
  });
});

describe("changesSince", () => {
  it("counts committed, uncommitted and untracked changes since the merge base", async () => {
    const root = repo();
    write(root, "b.yaml");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "b");
    git(root, "switch", "-q", "-c", "feature");
    write(root, "a.yaml");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "a");
    write(root, "b.yaml", "edited\n");
    write(root, "c dir/c.yaml");
    git(root, "switch", "-q", "main");
    // A commit on main after the branch left it: not the branch's change.
    git(root, "stash", "-q", "-u");
    write(root, "d.yaml");
    git(root, "add", ".");
    git(root, "commit", "-q", "-m", "d");
    git(root, "switch", "-q", "feature");
    git(root, "stash", "pop", "-q");
    const changes = await changesSince(root, "main");
    expect([...changes.changed].sort()).toEqual(["a.yaml", "b.yaml", "c dir/c.yaml"]);
    expect([...changes.deleted]).toEqual([]);
  });

  it("reports deleted files apart", async () => {
    const root = repo();
    git(root, "switch", "-q", "-c", "feature");
    unlinkSync(join(root, "base.yaml"));
    const changes = await changesSince(root, "main");
    expect([...changes.deleted]).toEqual(["base.yaml"]);
    expect([...changes.changed]).toEqual([]);
  });

  it("refuses an unknown ref and a ref starting with -", async () => {
    const root = repo();
    for (const ref of ["nope", "--output=x"]) {
      const error = await refusal(changesSince(root, ref));
      expect(error.exitCode).toBe(2);
      expect(error.message).toBe(UNKNOWN_REF_MESSAGE(ref));
    }
  });

  it("stops with how to fix a single-branch shallow clone, where the ref isn't even there", async () => {
    const origin = repo();
    git(origin, "switch", "-q", "-c", "feature");
    write(origin, "feature.yaml");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "f1");
    const clone = join(dir, "clone");
    // CI's default checkout: one branch, one commit.
    git(dir, "clone", "-q", "--depth", "1", "--branch", "feature", `file://${origin}`, clone);
    const error = await refusal(changesSince(clone, "origin/main"));
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(SHALLOW_HISTORY_MESSAGE("origin/main"));
  });

  it("stops with how to fix a shallow clone", async () => {
    const origin = repo();
    write(origin, "main-1.yaml");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "m1");
    git(origin, "switch", "-q", "-c", "feature", "HEAD~1");
    write(origin, "feature.yaml");
    git(origin, "add", ".");
    git(origin, "commit", "-q", "-m", "f1");
    const clone = join(dir, "clone");
    git(dir, "clone", "-q", "--depth", "1", "--no-single-branch", "--branch", "feature", `file://${origin}`, clone);
    const error = await refusal(changesSince(clone, "origin/main"));
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(SHALLOW_HISTORY_MESSAGE("origin/main"));
  });
});
