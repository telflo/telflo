import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Changes } from "./git.js";
import { configFolderOf, indexConfigs, resolveLink, selectChanged, type IndexedConfig } from "./layout.js";

/* The configs/ layout: its index (a temporary folder) and what a change selects (plain data). */

let root: string;

function write(path: string, text = "x\n"): void {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
}

function changes(changed: string[], deleted: string[] = []): Changes {
  return { changed: new Set(changed), deleted: new Set(deleted) };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "telflo-cli-layout-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("resolveLink", () => {
  it("resolves a link against the test file's folder", () => {
    expect(resolveLink("configs/a/tests/x.test.yaml", "fixtures/s.json")).toBe("configs/a/tests/fixtures/s.json");
    expect(resolveLink("configs/a/tests/x.test.yaml", "../../shared/s.json")).toBe("configs/shared/s.json");
    expect(resolveLink("x.test.yaml", "../outside.json")).toBe("../outside.json");
  });
});

describe("configFolderOf", () => {
  it("names the config folder of the layout's files only", () => {
    expect(configFolderOf("configs/a/config.yaml")).toBe("configs/a");
    expect(configFolderOf("configs/a/telflo.json")).toBe("configs/a");
    expect(configFolderOf("configs/a/tests/x.test.yaml")).toBe("configs/a");
    expect(configFolderOf("configs/a/tests/fixtures/deep/s.json")).toBe("configs/a");
    expect(configFolderOf("configs/a/README.md")).toBeUndefined();
    expect(configFolderOf("configs/a/tests/sub/x.test.yaml")).toBeUndefined();
    expect(configFolderOf("other/a/config.yaml")).toBeUndefined();
  });
});

describe("indexConfigs", () => {
  it("indexes each folder under configs/ with its test files", async () => {
    write("configs/logs/config.yaml");
    write("configs/logs/telflo.json", "{}");
    write("configs/logs/tests/pii.test.yaml", "sample: fixtures/app.json\ntests: [{sample: fixtures/debug.json}]\n");
    write("configs/bare/config.yaml");
    const files = ["configs/logs/config.yaml", "configs/logs/telflo.json", "configs/logs/tests/pii.test.yaml", "configs/bare/config.yaml"];
    expect(await indexConfigs(root, files)).toEqual([
      { name: "bare", folder: "configs/bare", testFiles: [] },
      {
        name: "logs",
        folder: "configs/logs",
        testFiles: [{ path: "configs/logs/tests/pii.test.yaml", samples: ["configs/logs/tests/fixtures/app.json", "configs/logs/tests/fixtures/debug.json"] }],
      },
    ]);
  });

  it("ignores test files outside tests/ or nested deeper", async () => {
    write("configs/a/config.yaml");
    write("configs/a/x.test.yaml", "rules: []\n");
    write("configs/a/tests/sub/y.test.yaml", "rules: []\n");
    write("other/z.test.yaml", "rules: []\n");
    const index = await indexConfigs(root, ["configs/a/config.yaml", "configs/a/x.test.yaml", "configs/a/tests/sub/y.test.yaml", "other/z.test.yaml"]);
    expect(index).toEqual([{ name: "a", folder: "configs/a", testFiles: [] }]);
  });

  it("marks a test file with bad YAML unreadable", async () => {
    write("configs/a/tests/bad.test.yml", "rules: [\n");
    expect(await indexConfigs(root, ["configs/a/tests/bad.test.yml"])).toEqual([
      { name: "a", folder: "configs/a", testFiles: [{ path: "configs/a/tests/bad.test.yml", samples: [], unreadable: true }] },
    ]);
  });
});

const INDEX: IndexedConfig[] = [
  {
    name: "logs",
    folder: "configs/logs",
    testFiles: [
      { path: "configs/logs/tests/pii.test.yaml", samples: ["configs/logs/tests/fixtures/app.json"] },
      { path: "configs/logs/tests/debug.test.yaml", samples: ["shared/lines.json"] },
      { path: "configs/logs/tests/bad.test.yaml", samples: [], unreadable: true },
    ],
  },
  { name: "bare", folder: "configs/bare", testFiles: [] },
];

describe("selectChanged", () => {
  it("selects a whole config when its config.yaml or telflo.json changed", () => {
    expect(selectChanged(INDEX, changes(["configs/logs/config.yaml"])).configs).toEqual([{ folder: "configs/logs", tests: "all" }]);
    expect(selectChanged(INDEX, changes(["configs/logs/telflo.json"])).configs).toEqual([{ folder: "configs/logs", tests: "all" }]);
  });

  it("selects a config without tests when its config changed", () => {
    expect(selectChanged(INDEX, changes(["configs/bare/config.yaml"])).configs).toEqual([{ folder: "configs/bare", tests: "all" }]);
  });

  it("selects one test file when only it changed", () => {
    expect(selectChanged(INDEX, changes(["configs/logs/tests/pii.test.yaml"])).configs).toEqual([
      { folder: "configs/logs", tests: ["configs/logs/tests/pii.test.yaml"] },
    ]);
  });

  it("selects the test files that use a changed sample, wherever it is", () => {
    expect(selectChanged(INDEX, changes(["shared/lines.json"])).configs).toEqual([{ folder: "configs/logs", tests: ["configs/logs/tests/debug.test.yaml"] }]);
    expect(selectChanged(INDEX, changes([], ["configs/logs/tests/fixtures/app.json"])).configs).toEqual([
      { folder: "configs/logs", tests: ["configs/logs/tests/pii.test.yaml"] },
    ]);
  });

  it("selects an unreadable test file only when it changed itself", () => {
    expect(selectChanged(INDEX, changes(["configs/logs/tests/bad.test.yaml"])).configs).toEqual([
      { folder: "configs/logs", tests: ["configs/logs/tests/bad.test.yaml"] },
    ]);
  });

  it("ignores other files in a config folder", () => {
    expect(selectChanged(INDEX, changes(["configs/logs/README.md", "configs/logs/notes.yaml"])).configs).toEqual([]);
  });

  it("reports a deleted config folder and deleted test files", () => {
    const selection = selectChanged(INDEX, changes([], ["configs/old/config.yaml", "configs/old/telflo.json", "configs/logs/tests/gone.test.yaml"]));
    expect(selection.configs).toEqual([]);
    expect(selection.removed).toEqual(["configs/logs/tests/gone.test.yaml", "configs/old"]);
  });

  it("lists changed YAML outside the layout as unmatched", () => {
    const selection = selectChanged(INDEX, changes(["helm/values.yaml", "ci.yml", "data.json", "configs/logs/config.yaml", "configs/logs/notes.yaml"]));
    expect(selection.unmatched).toEqual(["ci.yml", "configs/logs/notes.yaml", "helm/values.yaml"]);
  });
});
