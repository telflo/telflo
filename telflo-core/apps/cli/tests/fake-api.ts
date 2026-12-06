/*
 * A stand-in TelfloApi for the CLI's unit tests: every operation a `vi.fn`,
 * answered by the test, so a command's test sees no HTTP. The client's own
 * tests cover its requests; these cover what a command asks of it and what
 * it makes of the answer. The workflows run as they are, over this API.
 *
 * `useFakeApi()`, called at a test file's top, gives each test a fresh one
 * that every client the CLI creates uses, and keeps each client's options
 * (the token, the server, the organization's function, the User-Agent) for
 * the test to check. Test support only: never built or packed. Options can hold a token: tests check them with boolean canaries,
 * never by printing them.
 */

import { afterEach, beforeEach, vi, type Mock } from "vitest";
import { TELFLO_API_OPERATIONS, TelfloApiError, type TelfloApi, type TelfloApiOptions } from "@telflo/client";
import { setApiFactory } from "../src/client.js";

/** Every method a Mock of its own signature. */
export type FakeApi = { [Resource in keyof TelfloApi]: { [Method in keyof TelfloApi[Resource]]: TelfloApi[Resource][Method] & Mock } };

export interface FakeApiHandle {
  api: FakeApi;
  /** Each client's options, in the order the CLI made them. */
  clients: TelfloApiOptions[];
}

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

/** At a test file's top: each test gets a fresh fake API, which every client the CLI creates uses. */
export function useFakeApi(): FakeApiHandle {
  const handle: FakeApiHandle = { api: fakeApi(), clients: [] };
  beforeEach(() => {
    handle.api = fakeApi();
    handle.clients = [];
    setApiFactory((options) => {
      handle.clients.push(options);
      return handle.api as unknown as TelfloApi;
    });
  });
  afterEach(() => setApiFactory());
  return handle;
}
