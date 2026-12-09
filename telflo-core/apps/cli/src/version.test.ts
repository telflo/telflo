import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PACKAGE_ROOT, VERSION } from "./version.js";

describe("VERSION", () => {
  it("is the package's own version (0.3.1)", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(manifest.version);
    expect(VERSION).toBe("0.3.1");
  });

  it("PACKAGE_ROOT is the folder holding the package's manifest", () => {
    const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as { name: string };
    expect(manifest.name).toBe("@telflo/cli");
  });
});
