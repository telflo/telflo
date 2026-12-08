/*
 * The repo's layout (the requirements' section 6): `configs/` at the Git
 * root, each folder directly under it one config, with nothing else marking
 * it:
 *
 *   configs/<name>/
 *     config.yaml        the collector config
 *     telflo.json        its standard file (the collector version, …)
 *     tests/*.test.yaml  test files, directly in tests/
 *     tests/fixtures/**  samples
 *
 * The index lists each config and its test files with their samples
 * (resolved against the test file's folder, so a sample may live anywhere).
 * A change selects (`telflo test --changed-since`):
 *   - a config's config.yaml or telflo.json: the config and all its tests;
 *   - a test file: that file (one whose YAML can't be read only this way);
 *   - a sample: the test files that use it.
 * A deleted config folder, and a deleted test file, are reported as
 * removed; changed YAML outside the layout and used by no test is
 * "unmatched", a hint. Paths are repo-relative with forward slashes.
 */

import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { readTestFileLinks } from "@telflo/client";
import type { Changes } from "./git.js";

export const CONFIGS_FOLDER = "configs";
export const CONFIG_FILE = "config.yaml";
export const STANDARD_FILE = "telflo.json";
export const TEST_FILE_PATTERN = /\.test\.ya?ml$/;
const YAML_PATTERN = /\.ya?ml$/;

/** A test file and the samples it uses, repo-relative; `unreadable` when its YAML couldn't be read. */
export interface IndexedTestFile {
  path: string;
  samples: string[];
  unreadable?: true;
}

export interface IndexedConfig {
  name: string;
  /** `configs/<name>` */
  folder: string;
  testFiles: IndexedTestFile[];
}

/** A config a change selects: all its tests, or some test files. */
export interface ConfigSelection {
  folder: string;
  tests: "all" | string[];
}

export interface Selection {
  configs: ConfigSelection[];
  unmatched: string[];
  removed: string[];
}

/** A link of a test file, repo-relative: a path leaving the repo keeps its `../` and so never matches a change. */
export function resolveLink(testFilePath: string, link: string): string {
  return posix.normalize(posix.join(posix.dirname(testFilePath), link));
}

function isTestFilePath(parts: readonly string[]): boolean {
  return parts.length === 4 && parts[0] === CONFIGS_FOLDER && parts[2] === "tests" && TEST_FILE_PATTERN.test(parts[3]!);
}

/** The config folder (`configs/<name>`) of one of the layout's files, or undefined for any other path. */
export function configFolderOf(path: string): string | undefined {
  const parts = path.split("/");
  if (parts[0] !== CONFIGS_FOLDER || parts.length < 3 || parts[1] === "") return undefined;
  const rest = parts.slice(2);
  const isLayoutFile =
    (rest.length === 1 && (rest[0] === CONFIG_FILE || rest[0] === STANDARD_FILE)) ||
    isTestFilePath(parts) ||
    (rest.length >= 3 && rest[0] === "tests" && rest[1] === "fixtures");
  return isLayoutFile ? `${CONFIGS_FOLDER}/${parts[1]}` : undefined;
}

/** Every config folder under `configs/` holding any of the files given, with its test files, sorted by name. */
export async function indexConfigs(root: string, files: readonly string[]): Promise<IndexedConfig[]> {
  const byName = new Map<string, string[]>();
  for (const path of files) {
    const parts = path.split("/");
    if (parts[0] !== CONFIGS_FOLDER || parts.length < 3 || parts[1] === "") continue;
    const testFiles = byName.get(parts[1]!) ?? [];
    if (isTestFilePath(parts)) testFiles.push(path);
    byName.set(parts[1]!, testFiles);
  }
  const names = [...byName.keys()].sort();
  return Promise.all(
    names.map(async (name) => ({
      name,
      folder: `${CONFIGS_FOLDER}/${name}`,
      testFiles: await Promise.all(
        byName
          .get(name)!
          .sort()
          .map(async (path): Promise<IndexedTestFile> => {
            try {
              const links = readTestFileLinks(await readFile(join(root, path), "utf8"));
              return { path, samples: links.samples.map((sample) => resolveLink(path, sample)) };
            } catch {
              return { path, samples: [], unreadable: true };
            }
          }),
      ),
    })),
  );
}

export function selectChanged(index: readonly IndexedConfig[], changes: Changes): Selection {
  const touched = (path: string) => changes.changed.has(path) || changes.deleted.has(path);
  const configs: ConfigSelection[] = [];
  for (const config of index) {
    if (touched(`${config.folder}/${CONFIG_FILE}`) || touched(`${config.folder}/${STANDARD_FILE}`)) {
      configs.push({ folder: config.folder, tests: "all" });
      continue;
    }
    const tests = config.testFiles
      .filter((file) => touched(file.path) || (file.unreadable !== true && file.samples.some(touched)))
      .map((file) => file.path);
    if (tests.length > 0) configs.push({ folder: config.folder, tests });
  }

  const indexed = new Set(index.map((config) => config.folder));
  const removed = new Set<string>();
  for (const path of changes.deleted) {
    const folder = configFolderOf(path);
    if (folder !== undefined && !indexed.has(folder)) removed.add(folder);
    else if (TEST_FILE_PATTERN.test(path)) removed.add(path);
  }

  const samples = new Set(index.flatMap((config) => config.testFiles.flatMap((file) => file.samples)));
  const unmatched = [...changes.changed].filter((path) => YAML_PATTERN.test(path) && configFolderOf(path) === undefined && !samples.has(path));
  return { configs, unmatched: unmatched.sort(), removed: [...removed].sort() };
}
