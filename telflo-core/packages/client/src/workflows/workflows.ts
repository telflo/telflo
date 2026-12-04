import type { TelfloApi } from "../api/telflo-api.js";
import type { Sleep } from "../api/transport.js";

/*
 * The workflows the Telflo CLI and MCP server share: a client's choices
 * (which version or collector, several calls in order, how to wait) made
 * with ordinary calls to public operations through TelfloApi. Each takes
 * no input or output but those calls: no console, file system, environment
 * or exit code. Every choice it makes is in its result; its errors are
 * typed; its waiting takes the injected `sleep` and an AbortSignal, so a
 * test never waits.
 *
 * Each workflow lands with the phase of the API work that needs it:
 * pushing and pulling versions with the configurations' (phase 3), the
 * collector of a version with validation's (4), a group's version with the
 * fleets' (5), and running and waiting for tests with the test runs' (6).
 */

export interface WorkflowDependencies {
  /** Only the operations a workflow calls are used: a test's mock may hold just those. */
  api: TelfloApi;
  sleep?: Sleep | undefined;
}

/** The shared workflows (none yet: each lands with its phase). */
export type Workflows = Record<never, never>;

/** The workflows over `api` (the workflows to come use `_deps`). */
export function createWorkflows(_deps: WorkflowDependencies): Workflows {
  return {};
}
