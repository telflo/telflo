import { describe, expect, it, vi } from "vitest";
import { TelfloApiError, TelfloTransportError } from "./errors.js";
import { envelope, fakeFetch, json } from "./fake-fetch.test-helper.js";
import { createTelfloApi, RATE_LIMITED_MESSAGE } from "./telflo-api.js";
import { UNEXPECTED_REPLY_MESSAGE } from "./errors.js";
import {
  createTransport,
  DEFAULT_TIMEOUT_MS,
  LONG_TIMEOUT_MS,
  MAXIMUM_BYTES_REPLY_BYTES,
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
  // The server's release is telflo-api.test.ts' to check: these requests are the transport's.
  const api = createTelfloApi({ baseUrl: SERVER, token: "tf_x", fetch: fake.fetch, sleep, checkServerVersion: false, ...extra });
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
  ])("reads %j as %j seconds [2.13]", (header, seconds) => {
    expect(retryAfterSecondsOf(header)).toBe(seconds);
  });
});

describe("the transport", () => {
  it("retries a 429 after its Retry-After, telling the caller first, and answers the next reply [2.13, 2.14]", async () => {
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

  it("waits at most 60 s, however long Retry-After says [2.13]", async () => {
    const { api, sleep } = apiWith([
      envelope(429, "rate_limited", "Too many requests.", { "retry-after": "3600" }),
      json(200, { items: [], nextCursor: null }),
    ]);

    await api.flows.list();

    expect(sleep).toHaveBeenCalledWith(60_000, undefined);
  });

  it(`gives up after ${MAXIMUM_RATE_LIMIT_RETRIES} retries with the wait in the client's words [2.15]`, async () => {
    const limited = () => envelope(429, "too_many_requests", "Too many requests.", { "retry-after": "4" });
    const { api, calls } = apiWith([limited(), limited(), limited(), limited()]);

    const error = await refusal(api.flows.list());

    expect(calls).toHaveLength(MAXIMUM_RATE_LIMIT_RETRIES + 1);
    expect(error).toBeInstanceOf(TelfloApiError);
    expect(error).toMatchObject({ status: 429, code: "rate_limited", message: RATE_LIMITED_MESSAGE(4), retryAfterSeconds: 4 });
  });

  it("never retries a 429 without Retry-After (a full queue): its own words [2.13]", async () => {
    const { api, calls, sleep } = apiWith([envelope(429, "test_run_queue_full", "Your queue is full.")]);

    const error = await refusal(api.testRuns.get("run-1"));

    expect(calls).toHaveLength(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(error).toMatchObject({ status: 429, code: "test_run_queue_full", message: "Your queue is full." });
  });

  it("sends a retry's body again [2.13]", async () => {
    const { api, calls } = apiWith([
      envelope(429, "rate_limited", "Too many requests.", { "retry-after": "1" }),
      json(200, { valid: true, errors: [] }),
    ]);

    await api.validation.validate({ yaml: "receivers: {}\n" });

    expect(calls.map((call) => call.body)).toEqual([JSON.stringify({ yaml: "receivers: {}\n" }), JSON.stringify({ yaml: "receivers: {}\n" })]);
  });

  it("follows no redirect: a 3xx is fixed words, never its Location [2.8]", async () => {
    const { api } = apiWith([new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } })]);

    const error = await refusal(api.flows.list());

    expect(error).toBeInstanceOf(TelfloTransportError);
    expect(error).toMatchObject({ kind: "redirect", status: 302, message: REDIRECT_MESSAGE(302) });
  });

  it("names only the server's origin when it can't be reached, never the path or the fetch's words [2.19]", async () => {
    const { api } = apiWith([
      () => {
        throw new TypeError("fetch failed: https://telflo.example/api/public/v1/flows?token=tf_x");
      },
    ]);

    const error = await refusal(api.flows.list());

    expect(error).toMatchObject({ kind: "unreachable", message: UNREACHABLE_MESSAGE(SERVER) });
    expect((error as Error).message).toBe("Couldn't reach https://telflo.example.");
  });

  it("gives up an attempt at its timeout [2.10]", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeFetch(
        (_call, signal) =>
          new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      );
      const send = createTransport({ origin: SERVER, fetch: fake.fetch, sleep: async () => {} }, { timeoutMs: 1_000, maximumBytes: MAXIMUM_REPLY_BYTES });

      const pending = refusal(send(new Request(`${SERVER}/x`)));
      await vi.advanceTimersByTimeAsync(1_000);

      expect(await pending).toMatchObject({ kind: "timeout", message: TIMEOUT_MESSAGE(1_000) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a reply over the cap, declared or streamed [2.11]", async () => {
    const send = (answer: Response) =>
      createTransport({ origin: SERVER, fetch: fakeFetch(answer).fetch, sleep: async () => {} }, { timeoutMs: 1_000, maximumBytes: 4 })(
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

  it("drops a JSON reply's leading BOM [2.12]", async () => {
    const { api } = apiWith([new Response("﻿{\"items\":[],\"nextCursor\":null}", { status: 200, headers: { "content-type": "application/json" } })]);

    expect(await api.flows.list()).toEqual({ items: [], nextCursor: null });
  });

  it("stops at the caller's signal, waiting or not [2.28]", async () => {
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

describe("the transport, as the CLI's client has it", () => {
  it("counts a Retry-After that isn't whole seconds as 5 s [2.13]", async () => {
    const { api, sleep } = apiWith([envelope(429, "rate_limited", "Too many requests.", { "retry-after": "soon" }), json(200, { items: [], nextCursor: null })]);

    await api.flows.list();

    expect(sleep).toHaveBeenCalledWith(5000, undefined);
  });

  it("waits with real timers by default [2.13]", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeFetch(envelope(429, "rate_limited", "Too many requests.", { "retry-after": "1" }), json(200, { items: [], nextCursor: null }));
      const answered = createTelfloApi({ baseUrl: SERVER, fetch: fake.fetch }).flows.list();

      await vi.advanceTimersByTimeAsync(999);
      expect(fake.calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(await answered).toEqual({ items: [], nextCursor: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops one leading BOM, not two [2.12]", async () => {
    const { api } = apiWith([new Response("\uFEFF\uFEFF{}", { status: 200, headers: { "content-type": "application/json" } })]);

    expect(await refusal(api.flows.list())).toMatchObject({ kind: "invalid_reply", message: UNEXPECTED_REPLY_MESSAGE(200) });
  });

  it("times out after 30 s by default, and after 120 s for a run's queue and output [2.10]", async () => {
    vi.useFakeTimers();
    try {
      const hanging = () => (_call: unknown, signal: AbortSignal | undefined) =>
        new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      const { api } = apiWith([hanging(), hanging(), hanging()]);

      const standard = refusal(api.flows.list());
      await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS);
      expect(await standard).toMatchObject({ kind: "timeout", message: TIMEOUT_MESSAGE(DEFAULT_TIMEOUT_MS) });

      for (const call of [() => api.testRuns.queue({} as never), () => api.testRuns.output("run-1")]) {
        let settled = false;
        const long = refusal(call()).finally(() => {
          settled = true;
        });
        await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(LONG_TIMEOUT_MS - DEFAULT_TIMEOUT_MS);
        expect(await long).toMatchObject({ kind: "timeout", message: TIMEOUT_MESSAGE(LONG_TIMEOUT_MS) });
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a JSON reply over 16 MiB, streamed or declared [2.11]", async () => {
    const streamed = apiWith([new Response(`"${"a".repeat(MAXIMUM_REPLY_BYTES)}"`, { headers: { "content-type": "application/json" } })]);
    expect(await refusal(streamed.api.flows.list())).toMatchObject({ kind: "reply_too_large", message: REPLY_TOO_LARGE_MESSAGE });

    const declared = apiWith([
      new Response("{}", { headers: { "content-type": "application/json", "content-length": String(MAXIMUM_REPLY_BYTES + 1) } }),
    ]);
    expect(await refusal(declared.api.flows.list())).toMatchObject({ kind: "reply_too_large" });
  });

  it("reads a run's output past 16 MiB, up to 32 MiB, and refuses one over it [2.11]", async () => {
    const twenty = new Uint8Array(20 * 1024 * 1024).fill(0x62);
    const { api } = apiWith([new Response(twenty), new Response(new Uint8Array(MAXIMUM_BYTES_REPLY_BYTES + 1))]);

    expect((await api.testRuns.output("run-1")).byteLength).toBe(twenty.byteLength);
    expect(await refusal(api.testRuns.output("run-1"))).toMatchObject({ kind: "reply_too_large" });
  });

  it("uses the global fetch by default [2.1]", async () => {
    const fake = fakeFetch(json(200, { items: [], nextCursor: null }));
    vi.stubGlobal("fetch", fake.fetch);
    try {
      expect(await createTelfloApi({ baseUrl: SERVER }).flows.list()).toEqual({ items: [], nextCursor: null });
      expect(fake.calls).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
