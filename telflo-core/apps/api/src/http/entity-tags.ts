import { PRECONDITION_FAILED_MESSAGE, type PublicApiErrorCode } from "@telflo/contracts";
import { AppError } from "../errors.js";

/*
 * The public surface's entity tags, for concurrent edits: a resource's tag
 * is a strong, opaque `"<updatedAt in milliseconds>"`, sent as `ETag` on
 * every reply of one configuration or one version. A client compares it and
 * sends it back in `If-Match`; it never reads it, so what it holds can
 * change.
 *
 * `If-Match` is optional: a write without it is applied unchecked, the last
 * write winning. With it, the write goes ahead only when the resource's tag
 * is one it names, by HTTP's rules (RFC 9110 §13.1.1): `*` matches anything,
 * a list matches if one of its tags does, and a weak tag (`W/"…"`) never
 * matches, nor does anything that isn't a tag. Otherwise it is 412
 * `precondition_failed`, and nothing is written. The services check it
 * where they check the browser's `expectedUpdatedAt`, under the same lock:
 * one rule, answered in each surface's way.
 */

/** A write's `If-Match`, parsed: anything, or the save times its strong tags name (none, when no tag is one). */
export type IfMatch = { kind: "any" } | { kind: "tags"; updatedAts: readonly number[] };

/** A strong tag this API made: digits only, as many as a millisecond time can have. */
const STRONG_TAG = /^"([0-9]{1,16})"$/;

/** Each entity tag of a header's value, `W/` kept: a quoted string, possibly weak. */
const ENTITY_TAG = /(?:W\/)?"[^"]*"/g;

/** The tag of a resource last changed at `updatedAt`. */
export function entityTagOf(updatedAt: Date): string {
  return `"${updatedAt.getTime()}"`;
}

/**
 * A request's `If-Match`: undefined when it sent none (the write is
 * unchecked). Several header lines are one list. `*` alone is anything;
 * otherwise only its strong tags of this API's form count.
 */
export function parseIfMatch(header: string | string[] | undefined): IfMatch | undefined {
  if (header === undefined) return undefined;
  const value = (Array.isArray(header) ? header.join(",") : header).trim();
  if (value === "*") return { kind: "any" };
  const updatedAts: number[] = [];
  for (const tag of value.match(ENTITY_TAG) ?? []) {
    const strong = STRONG_TAG.exec(tag);
    if (strong !== null) updatedAts.push(Number(strong[1]));
  }
  return { kind: "tags", updatedAts };
}

/** Whether a resource last changed at `updatedAt` meets `ifMatch`; to the millisecond, as its tag holds it. */
export function ifMatchHolds(ifMatch: IfMatch, updatedAt: Date): boolean {
  return ifMatch.kind === "any" || ifMatch.updatedAts.includes(updatedAt.getTime());
}

/** 412 `precondition_failed`: the resource changed since the caller read it, and nothing was written. */
export function preconditionFailed(): AppError {
  return new AppError("precondition_failed" satisfies PublicApiErrorCode, PRECONDITION_FAILED_MESSAGE, 412);
}
