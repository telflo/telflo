/*
 * A fake fetch for the client's tests: each call recorded (method, URL,
 * headers, body), each answered by the next scripted reply.
 */

export interface RecordedCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
  redirect: RequestInit["redirect"];
}

export type Answer = Response | ((call: RecordedCall, signal: AbortSignal | undefined) => Response | Promise<Response>);

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export function envelope(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return json(status, { error: { code, message } }, headers);
}

export function fakeFetch(...answers: Answer[]): { fetch: typeof globalThis.fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fake: typeof globalThis.fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const body = init?.body === undefined || init.body === null ? undefined : new TextDecoder().decode(init.body as ArrayBuffer);
    const call: RecordedCall = { method: init?.method ?? "GET", url: String(input), headers, body, redirect: init?.redirect };
    calls.push(call);
    const answer = answers.shift();
    if (answer === undefined) throw new Error(`no answer scripted for call ${calls.length}`);
    return typeof answer === "function" ? answer(call, init?.signal ?? undefined) : answer;
  };
  return { fetch: fake, calls };
}
