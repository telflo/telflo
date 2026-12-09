import { TelfloTransportError, UNEXPECTED_REPLY_MESSAGE } from "./errors.js";

/*
 * A paged list (`/configurations`, `/fleets`): `{ items, nextCursor }`,
 * followed page by page while `nextCursor` is text. A reply that isn't a
 * page (no `items` list, or none at all), more than 100 pages, or a cursor
 * the server answers twice is a TelfloTransportError (`invalid_reply`),
 * never an endless loop.
 */

/** A page's size: the paged lists take 1 to 100. */
export const PAGE_LIMIT = 100;
/** How many pages `listAll` follows. */
export const MAXIMUM_PAGES = 100;

export const TOO_MANY_PAGES_MESSAGE = `The list is longer than ${MAXIMUM_PAGES} pages: the client stops there.`;
export const REPEATED_CURSOR_MESSAGE = "The server answered the same page twice: the client stops there.";

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** Every item of a paged list, in order. */
export async function listAll<T>(pageOf: (cursor: string | undefined) => Promise<Page<T> | undefined>): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAXIMUM_PAGES; page += 1) {
    const reply: unknown = await pageOf(cursor);
    if (!isPage<T>(reply)) throw new TelfloTransportError("invalid_reply", UNEXPECTED_REPLY_MESSAGE(200), 200);
    items.push(...reply.items);
    if (typeof reply.nextCursor !== "string") return items;
    if (seen.has(reply.nextCursor)) throw new TelfloTransportError("invalid_reply", REPEATED_CURSOR_MESSAGE);
    seen.add(reply.nextCursor);
    cursor = reply.nextCursor;
  }
  throw new TelfloTransportError("invalid_reply", TOO_MANY_PAGES_MESSAGE);
}

function isPage<T>(value: unknown): value is Page<T> {
  return typeof value === "object" && value !== null && Array.isArray((value as { items?: unknown }).items);
}
