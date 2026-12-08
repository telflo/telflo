/*
 * The index of a repo's test files: each `*.test.yaml` (or `.test.yml`)
 * among the files given, its `config:` and samples resolved against its own
 * folder to repo-relative paths. A file whose YAML can't be read is kept,
 * marked unreadable, so a change to it still runs it (and reports why).
 */

import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { readTestFileLinks } from "@telflo/client";
import { TEST_FILE_PATTERN, type IndexedTestFile } from "./select.js";

/** A link of a test file, repo-relative: a path leaving the repo keeps its `../` and so never matches a change. */
export function resolveLink(testFilePath: string, link: string): string {
  return posix.normalize(posix.join(posix.dirname(testFilePath), link));
}

export async function indexTestFiles(root: string, files: readonly string[]): Promise<IndexedTestFile[]> {
  const testFiles = files.filter((path) => TEST_FILE_PATTERN.test(path)).sort();
  return Promise.all(
    testFiles.map(async (path): Promise<IndexedTestFile> => {
      try {
        const links = readTestFileLinks(await readFile(join(root, path), "utf8"));
        return {
          path,
          ...(links.config === undefined ? {} : { config: resolveLink(path, links.config) }),
          samples: links.samples.map((sample) => resolveLink(path, sample)),
        };
      } catch {
        return { path, samples: [], unreadable: true };
      }
    }),
  );
}
