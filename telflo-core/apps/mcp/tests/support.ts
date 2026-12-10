/*
 * Test support for the MCP server: a fake TelfloApi (every operation a
 * `vi.fn`, answered by the test: a tool's test sees no HTTP; the workflows
 * run as they are over it), and an MCP client connected to the server in
 * memory. Never built or packed.
 */

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { vi, type Mock } from "vitest";
import { createWorkflows, TELFLO_API_OPERATIONS, TelfloApiError, type TelfloApi } from "@telflo/client";
import { createTelfloServer } from "../src/server.js";
import type { Session } from "../src/session.js";

/** Every method a Mock of its own signature. */
export type FakeApi = { [Resource in keyof TelfloApi]: { [Method in keyof TelfloApi[Resource]]: TelfloApi[Resource][Method] & Mock } };

export const SERVER = "https://telflo.example";

/** The API's refusal, as the client throws it. */
export function refusal(status: number, code: string | null, message: string, details?: unknown): TelfloApiError {
  return new TelfloApiError(status, code, message, details);
}

/** A fake API: every operation (and each resource's listAll) refuses a call the test didn't answer. */
export function fakeApi(): FakeApi {
  const api: Record<string, Record<string, Mock>> = {};
  const unanswered = (name: string) => vi.fn(() => Promise.reject(new Error(`the test didn't answer ${name}`)));
  for (const [resource, method] of Object.values(TELFLO_API_OPERATIONS)) {
    api[resource] ??= {};
    api[resource][method] = unanswered(`${resource}.${method}`);
  }
  for (const resource of ["configurations", "fleets"]) api[resource]!.listAll = unanswered(`${resource}.listAll`);
  return api as unknown as FakeApi;
}

/** A ready session over a fake API (its waits never wait). */
export function readySession(api: FakeApi): Session {
  const real = api as unknown as TelfloApi;
  let now = 0;
  const sleep = async (milliseconds: number) => void (now += milliseconds);
  return { kind: "ready", client: { server: SERVER, organizationId: null, api: real, workflows: createWorkflows({ api: real, sleep, now: () => now }) } };
}

/** An MCP client talking to the server in memory. */
export async function connect(session: Session): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createTelfloServer(session).connect(serverTransport);
  const client = new Client({ name: "telflo-mcp-tests", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

/** A tool's answer: its structured content, whether it was an error, and its text. */
export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text?: string }>).map((block) => block.text ?? "").join("");
  return { isError: result.isError === true, structured: result.structuredContent as Record<string, unknown> | undefined, text };
}
