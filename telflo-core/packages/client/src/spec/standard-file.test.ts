import { describe, expect, it } from "vitest";
import { parseStandardFile, StandardFileError } from "./standard-file.js";

/* telflo.json, a config's standard file: its fields checked, its words naming fields only. */

const ID = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";

function refusal(source: string): StandardFileError {
  try {
    parseStandardFile(source);
  } catch (error) {
    expect(error).toBeInstanceOf(StandardFileError);
    return error as StandardFileError;
  }
  throw new Error("expected a refusal");
}

function file(fields: Record<string, unknown>): string {
  return JSON.stringify({ format: 1, collectorVersion: "0.147.0", ...fields });
}

describe("parseStandardFile", () => {
  it("reads a full file", () => {
    expect(parseStandardFile(file({ configurationId: ID, distribution: "otelcol-contrib", targets: { staging: {} } }))).toEqual({
      format: 1,
      collectorVersion: "0.147.0",
      configurationId: ID,
      distribution: "otelcol-contrib",
      targets: { staging: {} },
    });
  });

  it("reads a file saved with a byte-order mark", () => {
    expect(parseStandardFile(`\uFEFF${file({})}`)).toEqual({ format: 1, collectorVersion: "0.147.0" });
  });

  it("treats an empty configurationId as not created", () => {
    expect(parseStandardFile(file({ configurationId: "" }))).toEqual({ format: 1, collectorVersion: "0.147.0" });
    expect(parseStandardFile(file({}))).toEqual({ format: 1, collectorVersion: "0.147.0" });
  });

  it("refuses a configurationId that isn't a UUID", () => {
    expect(refusal(file({ configurationId: "prod" })).field).toBe("configurationId");
    expect(refusal(file({ configurationId: 3 })).field).toBe("configurationId");
  });

  it("refuses a missing or empty collectorVersion", () => {
    expect(refusal(JSON.stringify({ format: 1 })).field).toBe("collectorVersion");
    expect(refusal(file({ collectorVersion: " " })).field).toBe("collectorVersion");
  });

  it("refuses a format other than 1", () => {
    expect(refusal(file({ format: 2 })).field).toBe("format");
    expect(refusal(JSON.stringify({ collectorVersion: "0.147.0" })).field).toBe("format");
  });

  it("refuses unknown keys", () => {
    const error = refusal(file({ collector_version: "0.1.0" }));
    expect(error.field).toBe("collector_version");
    expect(error.message.startsWith("telflo.json: ")).toBe(true);
  });

  it("refuses a distribution that isn't text and targets that aren't an object", () => {
    expect(refusal(file({ distribution: 1 })).field).toBe("distribution");
    expect(refusal(file({ targets: [] })).field).toBe("targets");
  });

  it("refuses JSON that doesn't parse or isn't an object, naming no text", () => {
    const broken = refusal('{"collectorVersion": "secret-value"');
    expect(broken.field).toBeUndefined();
    expect(broken.message).not.toContain("secret-value");
    expect(refusal("[1]").field).toBeUndefined();
  });
});
