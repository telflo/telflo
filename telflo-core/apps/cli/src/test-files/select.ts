/*
 * Which test files a change selects (`telflo test --changed-since`), from
 * the index of every test file's links. Plain data, no I/O.
 *
 * - A test file runs when it changed, or its config, or one of its samples
 *   (a deleted one too: the run then says what's missing). A test file
 *   whose links couldn't be read runs only when it changed itself.
 * - Unmatched: changed YAML that no test file is, or points to: "no test
 *   configuration found", a hint that doesn't change the exit code.
 * - Removed: deleted test files, reported; nothing is deleted in Telflo.
 *
 * Paths are repo-relative with forward slashes; each list is sorted.
 */

import type { Changes } from "./git.js";

/** A test file and what it points to, repo-relative; `unreadable` when its links couldn't be read. */
export interface IndexedTestFile {
  path: string;
  config?: string;
  samples: string[];
  unreadable?: true;
}

export interface Selection {
  selected: string[];
  unmatched: string[];
  removed: string[];
}

export const TEST_FILE_PATTERN = /\.test\.ya?ml$/;
const YAML_PATTERN = /\.ya?ml$/;

export function selectTestFiles(index: readonly IndexedTestFile[], changes: Changes): Selection {
  const touched = (path: string | undefined) => path !== undefined && (changes.changed.has(path) || changes.deleted.has(path));
  const selected = index
    .filter((file) => touched(file.path) || (file.unreadable !== true && (touched(file.config) || file.samples.some(touched))))
    .map((file) => file.path);
  const pointedTo = new Set(index.flatMap((file) => [...(file.config === undefined ? [] : [file.config]), ...file.samples]));
  const unmatched = [...changes.changed].filter((path) => YAML_PATTERN.test(path) && !TEST_FILE_PATTERN.test(path) && !pointedTo.has(path));
  const removed = [...changes.deleted].filter((path) => TEST_FILE_PATTERN.test(path));
  return { selected: selected.sort(), unmatched: unmatched.sort(), removed: removed.sort() };
}
