import { TelfloTransportError, UNEXPECTED_REPLY_MESSAGE } from "./errors.js";

/*
 * The fetch every request goes through (openapi-fetch's `fetch`). One
 * request, as the Telflo CLI has always sent it:
 *
 * - No redirect is followed (`redirect: "manual"`): a 3xx is a
 *   TelfloTransportError, so the Authorization header never goes elsewhere.
 * - Every attempt has a timeout (30 s, or the operation's own), joined with
 *   the caller's AbortSignal.
 * - A reply is read whole, at most `maximumBytes` (what it declares or what
 *   it streams), else `reply_too_large`.
 * - A 429 with `Retry-After` (whole seconds; a value that isn't counts as
 *   5) is retried after it, each wait at most 60 s, at most 3 times;
 *   `onRateLimitWait` hears each wait first. A 429 without one, or the
 *   last, is answered as it is.
 * - A JSON reply's one leading BOM is dropped (the Response's own UTF-8
 *   decoding drops it); a 2xx JSON reply that starts with two is
 *   `invalid_reply`, as JSON.parse would answer, since Node's decoding drops
 *   both. A run's output, read as bytes, keeps its BOM.
 *
 * - The rebuilt reply's `Content-Length` is the bytes read, so an empty
 *   reply reads as none (openapi-fetch answers it as no data).
 *
 * Errors are fixed words: never the path, a header or the fetch's own text;
 * a server that can't be reached is named by its origin only.
 */

/** Every request's timeout but the long ones. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** A test run's queue and its output. */
export const LONG_TIMEOUT_MS = 120_000;
/** Retries of one request after a 429 with `Retry-After`. */
export const MAXIMUM_RATE_LIMIT_RETRIES = 3;
/** The longest one wait lasts, whatever `Retry-After` says. */
export const MAXIMUM_RETRY_WAIT_SECONDS = 60;
/** A `Retry-After` that isn't whole seconds counts as this. */
export const BAD_RETRY_AFTER_SECONDS = 5;
/** The largest JSON reply read. */
export const MAXIMUM_REPLY_BYTES = 16 * 1024 * 1024;
/** The largest bytes reply (a test run's output). */
export const MAXIMUM_BYTES_REPLY_BYTES = 32 * 1024 * 1024;

export const REDIRECT_MESSAGE = (status: number): string =>
  `The server answered with a redirect (HTTP ${status}), which the client doesn't follow. Check the server's address.`;
export const UNREACHABLE_MESSAGE = (origin: string): string => `Couldn't reach ${origin}.`;
export const TIMEOUT_MESSAGE = (timeoutMs: number): string => `The server didn't answer within ${Math.round(timeoutMs / 1000)} s.`;
export const REPLY_TOO_LARGE_MESSAGE = "The reply was larger than expected.";

export type Sleep = (milliseconds: number, signal?: AbortSignal) => Promise<void>;

/** What every request shares. */
export interface TransportOptions {
  /** The server's origin, named when it can't be reached. */
  origin: string;
  fetch: typeof fetch;
  sleep: Sleep;
  /** Hears each wait after a 429, in whole seconds, before it begins (the CLI prints a note). */
  onRateLimitWait?: ((seconds: number) => void) | undefined;
  /** Hears each reply the request ends with (not a 429 it retried), before it is answered. */
  onReply?: ((response: Response) => void) | undefined;
  /** Cancels every request and wait. */
  signal?: AbortSignal | undefined;
}

/** What one operation sets. */
export interface AttemptOptions {
  timeoutMs: number;
  maximumBytes: number;
}

/** `Retry-After` in whole seconds; a bad value counts as 5; undefined when there is none. */
export function retryAfterSecondsOf(header: string | null): number | undefined {
  if (header === null) return undefined;
  const value = header.trim();
  return /^\d{1,9}$/.test(value) ? Number(value) : BAD_RETRY_AFTER_SECONDS;
}

export function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/** The fetch openapi-fetch calls for one operation. */
export function createTransport(options: TransportOptions, attempt: AttemptOptions): (request: Request) => Promise<Response> {
  return async (request) => {
    for (let retries = 0; ; retries += 1) {
      const response = await send(options, request.clone(), attempt);
      if (response.status === 429) {
        const seconds = retryAfterSecondsOf(response.headers.get("retry-after"));
        if (seconds !== undefined && retries < MAXIMUM_RATE_LIMIT_RETRIES) {
          const wait = Math.min(seconds, MAXIMUM_RETRY_WAIT_SECONDS);
          options.onRateLimitWait?.(wait);
          await options.sleep(wait * 1000, options.signal);
          continue;
        }
      }
      options.onReply?.(response);
      return response;
    }
  };
}

/** One attempt, its body read within the timeout and the cap; a redirect, a network failure or the timeout as fixed words. */
async function send(options: TransportOptions, request: Request, attempt: AttemptOptions): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, attempt.timeoutMs);
  const abort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    const body = request.body === null ? undefined : await request.arrayBuffer();
    const response = await options.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      ...(body === undefined ? {} : { body }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      throw new TelfloTransportError("redirect", REDIRECT_MESSAGE(response.status), response.status);
    }
    const bytes = await readCapped(response, attempt.maximumBytes);
    const isJson = (response.headers.get("content-type") ?? "").toLowerCase().includes("json");
    if (response.ok && isJson && startsWithBom(bytes) && startsWithBom(bytes.subarray(3))) {
      throw new TelfloTransportError("invalid_reply", UNEXPECTED_REPLY_MESSAGE(response.status), response.status);
    }
    // A null-body status (204) takes no body at all, not even an empty one.
    const nullBody = response.status === 204 || response.status === 205 || response.status === 304;
    const headers = new Headers(response.headers);
    if (nullBody) headers.delete("content-length");
    else headers.set("content-length", String(bytes.byteLength));
    return new Response(nullBody ? null : bytes, { status: response.status, statusText: response.statusText, headers });
  } catch (error) {
    if (error instanceof TelfloTransportError) throw error;
    if (options.signal?.aborted) throw options.signal.reason;
    if (timedOut) throw new TelfloTransportError("timeout", TIMEOUT_MESSAGE(attempt.timeoutMs));
    // Never the error's own text: it can name the URL.
    throw new TelfloTransportError("unreachable", UNREACHABLE_MESSAGE(options.origin));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
}

function startsWithBom(bytes: Uint8Array): boolean {
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

/** A reply's body as bytes, refused past `maximumBytes`: what it declares or what it streams. */
async function readCapped(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maximumBytes) {
    await response.body?.cancel();
    throw new TelfloTransportError("reply_too_large", REPLY_TOO_LARGE_MESSAGE, response.status);
  }
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximumBytes) {
      await reader.cancel();
      throw new TelfloTransportError("reply_too_large", REPLY_TOO_LARGE_MESSAGE, response.status);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
