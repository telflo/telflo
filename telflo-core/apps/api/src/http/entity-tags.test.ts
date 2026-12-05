import { describe, expect, it } from "vitest";
import { entityTagOf, ifMatchHolds, parseIfMatch, preconditionFailed } from "./entity-tags.js";

/*
 * The public surface's entity tags: a strong `"<ms>"` per resource, and
 * `If-Match` by HTTP's rules (rows 3.10, 3.13 and 3.35).
 */

const at = new Date("2026-12-05T14:03:21.512Z");

describe("entity tags", () => {
  it("[3.10] a resource's tag is its updatedAt in milliseconds, quoted: strong and opaque", () => {
    expect(entityTagOf(at)).toBe('"1796479401512"');
  });

  it("[3.35] no If-Match is no precondition: the write is unchecked", () => {
    expect(parseIfMatch(undefined)).toBeUndefined();
  });

  it("[3.13] `*` matches anything", () => {
    expect(parseIfMatch("*")).toEqual({ kind: "any" });
    expect(parseIfMatch(" * ")).toEqual({ kind: "any" });
    expect(ifMatchHolds({ kind: "any" }, at)).toBe(true);
  });

  it("[3.13] a tag matches its own time only, to the millisecond", () => {
    const ifMatch = parseIfMatch(entityTagOf(at))!;
    expect(ifMatchHolds(ifMatch, at)).toBe(true);
    expect(ifMatchHolds(ifMatch, new Date(at.getTime() + 1))).toBe(false);
  });

  it("[3.13] a list matches if one of its tags does, across header lines too", () => {
    expect(ifMatchHolds(parseIfMatch(`"1", ${entityTagOf(at)}, "2"`)!, at)).toBe(true);
    expect(ifMatchHolds(parseIfMatch(['"1"', entityTagOf(at)])!, at)).toBe(true);
    expect(ifMatchHolds(parseIfMatch('"1", "2"')!, at)).toBe(false);
  });

  it("[3.13] a weak tag never matches, nor anything that isn't a tag of this API's", () => {
    for (const header of [`W/${entityTagOf(at)}`, String(at.getTime()), '"abc"', '""', "", "*, \"1\"", `"${"9".repeat(17)}"`]) {
      expect(ifMatchHolds(parseIfMatch(header)!, at)).toBe(false);
    }
  });

  it("a stale tag is 412 precondition_failed, in fixed words", () => {
    const error = preconditionFailed();
    expect({ code: error.code, statusCode: error.statusCode, message: error.message }).toEqual({
      code: "precondition_failed",
      statusCode: 412,
      message: "This changed since it was read. Nothing was saved: read it again, then retry.",
    });
  });
});
