/*
 * The Git a repo's test run needs (`telflo test --changed-since`, `--all`):
 * the repo's root, its files, and what changed since a ref.
 *
 * - Files: tracked and untracked, `.gitignore` honored, only those on disk
 *   (a tracked file deleted in the working copy isn't a file to read).
 * - Changes: the files on disk against Git's merge base of the ref and
 *   HEAD (`git diff main...` compares the same way), so a commit that
 *   landed on the ref after the branch left it changes nothing. Committed,
 *   uncommitted and untracked files count; ignored ones don't. Deleted
 *   files are kept apart.
 * - A ref Git doesn't know, or one that starts with `-` (it would be read
 *   as an option), is a usage error; so is a ref with no history shared
 *   with HEAD, with how to fix it. In a shallow clone a ref Git doesn't
 *   know (CI's default checkout fetches one branch) gets that fix too.
 * - Outside a repository (or without Git) there's no root; any other
 *   refusal (a repository Git won't read, such as "dubious ownership" in
 *   a CI container) is a usage error quoting Git's first line.
 *
 * Paths are repo-relative with forward slashes, as Git prints them. Git
 * runs with `execFile` (no shell), its output split on NUL (`-z`).
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { EXIT, ExitError, terminalText } from "../output.js";

export interface Changes {
  changed: Set<string>;
  deleted: Set<string>;
}

export const NOT_A_REPOSITORY_MESSAGE = "--changed-since and --all need a Git repository: run telflo test inside one, or name test files.";
export const UNKNOWN_REF_MESSAGE = (ref: string): string => `Git doesn't know ${ref}: name a branch, tag or commit (in CI often origin/main).`;
export const GIT_REFUSED_MESSAGE = (words: string): string => `Git couldn't read the repository: ${words}`;
export const SHALLOW_HISTORY_MESSAGE = (ref: string): string =>
  `Git has no history shared with ${ref} (a shallow clone?): fetch it, e.g. git fetch --unshallow, or fetch-depth: 0 in GitHub Actions.`;

/** Git's output: a repo's file list can be long. */
const MAXIMUM_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Git's refusal: its stderr, and whether Git itself is missing. */
class GitFailure extends Error {
  constructor(
    readonly stderr: string,
    readonly gitMissing: boolean,
  ) {
    super("git failed");
  }
}

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, maxBuffer: MAXIMUM_OUTPUT_BYTES, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error === null) resolve(stdout);
      else reject(new GitFailure(String(stderr ?? ""), (error as NodeJS.ErrnoException).code === "ENOENT"));
    });
  });
}

/** Git's first line, its "fatal: " left out, safe for the terminal. */
function firstLine(stderr: string): string {
  const line = stderr.split("\n").find((each) => each.trim() !== "") ?? "";
  return terminalText(line.replace(/^(fatal|error): /, "").trim()) || "it gave no reason.";
}

function entries(output: string): string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

/** The repo's root (Git's own spelling of it), or null outside a repository or without Git. */
export async function gitRoot(cwd: string): Promise<string | null> {
  try {
    return (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
  } catch (error) {
    if (!(error instanceof GitFailure) || error.gitMissing || /not a git repository/i.test(error.stderr)) return null;
    throw new ExitError(GIT_REFUSED_MESSAGE(firstLine(error.stderr)), EXIT.USAGE);
  }
}

/** Tracked and untracked files on disk, `.gitignore` honored, repo-relative. */
export async function listFiles(root: string): Promise<string[]> {
  const listed = entries(await git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]));
  return [...new Set(listed)].filter((path) => existsSync(join(root, path)));
}

/** What changed on disk since the merge base of `ref` and HEAD; untracked files are changes. */
export async function changesSince(root: string, ref: string): Promise<Changes> {
  if (ref.startsWith("-")) throw new ExitError(UNKNOWN_REF_MESSAGE(ref), EXIT.USAGE);
  try {
    await git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  } catch {
    const shallow = (await git(root, ["rev-parse", "--is-shallow-repository"]).catch(() => "")).trim() === "true";
    throw new ExitError(shallow ? SHALLOW_HISTORY_MESSAGE(ref) : UNKNOWN_REF_MESSAGE(ref), EXIT.USAGE);
  }
  let base: string;
  try {
    base = (await git(root, ["merge-base", ref, "HEAD"])).trim();
  } catch {
    throw new ExitError(SHALLOW_HISTORY_MESSAGE(ref), EXIT.USAGE);
  }
  const changes: Changes = { changed: new Set(), deleted: new Set() };
  // `--name-status -z`: a status, then its path, each NUL-ended.
  const diff = entries(await git(root, ["diff", "--name-status", "--no-renames", "-z", base]));
  for (let index = 0; index + 1 < diff.length; index += 2) {
    (diff[index] === "D" ? changes.deleted : changes.changed).add(diff[index + 1]!);
  }
  for (const path of entries(await git(root, ["ls-files", "--others", "--exclude-standard", "-z"]))) changes.changed.add(path);
  return changes;
}
