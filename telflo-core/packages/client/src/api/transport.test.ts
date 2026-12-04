import { describe, expect, it, vi } from "vitest";
import { TelfloApiError, TelfloTransportError } from "./errors.js";
import { envelope, fakeFetch, json } from "./fake-fetch.test-helper.js";
import { createTelfloApi, RATE_LIMITED_MESSAGE } from "./telflo-api.js";
import {
  createTransport,
  MAXIMUM_RATE_LIMIT_RETRIES,
  MAXIMUM_REPLY_BYTES,
  REDIRECT_MESSAGE,
  REPLY_TOO_LARGE_MESSAGE,
  retryAfterSecondsOf,
  TIMEOUT_MESSAGE,
  UNREACHABLE_MESSAGE,
} from "./transport.js";

/*
 * The transport every request goes through: 429 retries after Retry-After,
 * no redirect followed, a timeout per attempt, the reply's size capped, a
 * JSON reply's BOM dropped, and fixed words for every failure. Waits run on
 * a fake sleep.
 */

const SERVER = "https://telflo.example";

function apiWith(answers: Parameters<typeof fakeFetch>, extra: { onRateLimitWait?: (seconds: number) => void } = {}) {
  const fake = fakeFetch(...answers);
  const sleep = vi.fn(async () => {});
  const api = createTelfloApi({ baseUrl: SERVER, token: "tf_x", fetch: fake.fetch, sleep, ...extra });
  return { api, calls: fake.calls, sleep };
}

async function refusal(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error,
  );
}

describe("Retry-After", () => {
  it.each<[string | null, number | undefined]>([
    [null, undefined],
    ["7", 7],
    [" 12 ", 12],
    ["soon", 5],
    ["Wed, 21 Oct 2026 07:28:00 GMT", 5],
    ["-1", 5],
  ])("reads %j as %j seconds", (header, seconds) => {
    expect(retryAfterSecondsOf(header)).toBe(seconds);
  });
});

describe("the transport", () => {
  it("retries a 429 after its Retry-After, telling the caller first, and answers the next reply", async () => {
    const waits: number[] = [];
    const { api, calls, sleep } = apiWith(
      [envelope(429, "rate_limited", "Too many requests.", { "retry-after": "2" }), json(200, { items: [], nextCursor: null })],
      { onRateLimitWait: (seconds) => waits.push(seconds) },
    );

    await api.flows.list();

    expect(calls).toHaveLength(2);
    expect(waits).toEqual([2]);
    expect(sleep).toHaveBeenCalledWith(2000, undefined);
  });

  it("waits at most 60 s, however long Retry-After says", async () => {
    const { api, sleep } = apiWith([
      envelope(429, "rate_limited", "Too many requests.", { "retry-after": "3600" }),
      json(200, { items: [], nextCursor: null }),
    ]);

    await api.flows.list();

    expect(sleep).toHaveBeenCalledWith(60_000, undefined);
  });

  it(`gives up after ${MAXIMUM_RATE_LIMIT_RETRIES} retries with the wait in the client's words`, async () => {
    const limited = () => envelope(429, "rate_limited", "Too many requests.", { "retry-after": "4" });
    const { api, calls } = apiWith([limited(), limited(), limited(), limited()]);

    const error = await refusal(api.flows.list());

    expect(calls).toHaveLength(MAXIMUM_RATE_LIMIT_RETRIES + 1);
    expect(error).toBeInstanceOf(TelfloApiError);
    expect(error).toMatchObject({ status: 429, code: "rate_limited", message: RATE_LIMITED_MESSAGE(4), retryAfterSeconds: 4 });
  });

  it("never retries a 429 without Retry-After (a full queue): its own words", async () => {
    const { api, calls, sleep } = apiWith([envelope(429, "test_run_queue_full", "Your queue is full.")]);

    const error = await refusal(api.testRuns.get("run-1"));

    expect(calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(error).toMatchObject({ status: 429, code: "test_run_queue_full", message: "Your queue is full." });
  });

  it("sends a retry's body again", async () => {
    const { api, calls } = apiWith([
      envelope(429, "rate_limited", "Too many requests.", { "retry-after": "1" }),
      json(200, { valid: true, errors: [] }),
    ]);

    await api.validation.validate({ yaml: "receivers: {}\n" });

    expect(calls.map((call) => call.body)).toEqual([JSON.stringify({ yaml: "receivers: {}\n" }), JSON.stringify({ yaml: "receivers: {}\n" })]);
  });

  it("follows no redirect: a 3xx is fixed words, never its Location", async () => {
    const { api } = apiWith([new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } })]);

    const error = await refusal(api.flows.list());

    expect(error).toBeInstanceOf(TelfloTransportError);
    expect(error).toMatchObject({ kind: "redirect", status: 302, message: REDIRECT_MESSAGE(302) });
  });

  it("answers a network failure in fixed words, never the URL", async () => {
    const { api } = apiWith([
      () => {
        throw new TypeError("fetch failed: https://telflo.example/api/public/v1/flows");
      },
    ]);

    const error = await refusal(api.flows.list());

    expect(error).toMatchObject({ kind: "unreachable", message: UNREACHABLE_MESSAGE });
  });

  it("gives up an attempt at its timeout", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeFetch(
        (_call, signal) =>
          new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      );
      const send = createTransport({ fetch: fake.fetch, sleep: async () => {} }, { timeoutMs: 1_000, maximumBytes: MAXIMUM_REPLY_BYTES });

      const pending = refusal(send(new Request(`${SERVER}/x`)));
      await vi.advanceTimersByTimeAsync(1_000);

      expect(await pending).toMatchObject({ kind: "timeout", message: TIMEOUT_MESSAGE(1_000) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a reply over the cap, declared or streamed", async () => {
    const send = (answer: Response) =>
      createTransport({ fetch: fakeFetch(answer).fetch, sleep: async () => {} }, { timeoutMs: 1_000, maximumBytes: 4 })(
        new Request(`${SERVER}/x`),
      );

    expect(await refusal(send(new Response("12345", { headers: { "content-length": "5" } })))).toMatchObject({
      kind: "reply_too_large",
      message: REPLY_TOO_LARGE_MESSAGE,
    });
    const streamed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        controller.enqueue(new Uint8Array([4, 5]));
        controller.close();
      },
    });
    expect(await refusal(send(new Response(streamed)))).toMatchObject({ kind: "reply_too_large" });
  });

  it("drops a JSON reply's leading BOM", async () => {
    const { api } = apiWith([new Response("﻿{\"items\":[],\"nextCursor\":null}", { status: 200, headers: { "content-type": "application/json" } })]);

    expect(await api.flows.list()).toEqual({ items: [], nextCursor: null });
  });

  it("stops at the caller's signal, waiting or not", async () => {
    const controller = new AbortController();
    const fake = fakeFetch(envelope(429, "rate_limited", "Too many requests.", { "retry-after": "1" }));
    const api = createTelfloApi({
      baseUrl: SERVER,
      fetch: fake.fetch,
      signal: controller.signal,
      sleep: async () => {
        controller.abort(new Error("stopped"));
        throw controller.signal.reason;
      },
    });

    expect(await refusal(api.flows.list())).toMatchObject({ message: "stopped" });
    expect(fake.calls).toHaveLength(1);
  });
});
