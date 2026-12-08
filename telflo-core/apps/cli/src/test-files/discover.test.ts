import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { indexTestFiles, resolveLink } from "./discover.js";

/* Reading every test file's links into the index, against a temporary folder. */

let root: string;

function write(path: string, text: string): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "telflo-cli-discover-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("resolveLink", () => {
  it("resolves a link against the test file's folder", () => {
    expect(resolveLink("configs/a/tests/x.test.yaml", "../config.yaml")).toBe("configs/a/config.yaml");
    expect(resolveLink("configs/a/tests/x.test.yaml", "./fixtures/s.json")).toBe("configs/a/tests/fixtures/s.json");
    expect(resolveLink("x.test.yaml", "../outside.yaml")).toBe("../outside.yaml");
  });
});

describe("indexTestFiles", () => {
  it("resolves config and samples against the test file's folder", async () => {
    write("configs/a/tests/x.test.yaml", "config: ../config.yaml\nsample: fixtures/s.json\n");
    expect(await indexTestFiles(root, ["configs/a/tests/x.test.yaml"])).toEqual([
      { path: "configs/a/tests/x.test.yaml", config: "configs/a/config.yaml", samples: ["configs/a/tests/fixtures/s.json"] },
    ]);
  });

  it("marks a file with bad YAML unreadable", async () => {
    write("bad.test.yaml", "config: [\n");
    expect(await indexTestFiles(root, ["bad.test.yaml"])).toEqual([{ path: "bad.test.yaml", samples: [], unreadable: true }]);
  });

  it("indexes only *.test.yaml and *.test.yml", async () => {
    write("a.test.yaml", "config: a.yaml\n");
    write("b.test.yml", "config: b.yaml\n");
    write("c.yaml", "config: c.yaml\n");
    write("d.test.json", "{}");
    const paths = (await indexTestFiles(root, ["a.test.yaml", "b.test.yml", "c.yaml", "d.test.json"])).map((file) => file.path);
    expect(paths).toEqual(["a.test.yaml", "b.test.yml"]);
  });
});
