/*
 * The CLI's integration harness: the real API on the test database
 * (api-harness.ts, which the MCP server's integration tests share), and the
 * CLI run in process (run-cli.ts). Test support only: never built or packed.
 */

export * from "./api-harness.js";
export { fakeStdin, runCli, type CliRun, type FakeStdin } from "./run-cli.js";
