import { TelfloTransportError } from "./errors.js";

/*
 * A paged list (`/configurations`, `/fleets`): `{ items, nextCursor }`,
 * followed page by page. At most 100 pages, and a cursor the server
 * answers twice stops it: either is a TelfloTransportError
 * (`invalid_reply`), never an endless loop.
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
export async function listAll<T>(pageOf: (cursor: string | undefined) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAXIMUM_PAGES; page += 1) {
    const reply = await pageOf(cursor);
    items.push(...reply.items);
    if (reply.nextCursor === null) return items;
    if (seen.has(reply.nextCursor)) throw new TelfloTransportError("invalid_reply", REPEATED_CURSOR_MESSAGE);
    seen.add(reply.nextCursor);
    cursor = reply.nextCursor;
  }
  throw new TelfloTransportError("invalid_reply", TOO_MANY_PAGES_MESSAGE);
}
