import { describe, expect, it } from "vitest";
import { LoginError } from "@telflo/login";
import { call, connect, fakeApi, readySession } from "../tests/support.js";
import { INSTRUCTIONS } from "./instructions.js";

/* The server as a host sees it: its tools, their annotations, its instructions, and a session with no login. */

const READS = [
  "whoami",
  "list_organizations",
  "list_flows",
  "get_flow",
  "list_configurations",
  "get_configuration",
  "get_configuration_version",
  "get_validation_rules",
  "validate_configuration",
  "lint_ottl",
  "get_test_run",
  "list_fleets",
  "list_groups",
];
const WRITES = ["create_configuration", "push_configuration_version", "publish_configuration_version", "run_test", "create_fleet", "create_group", "assign_version"];

describe("the server", () => {
  it("offers its 20 tools, each with words, an input and an output schema", async () => {
    const { tools, instructions } = await connect(readySession(fakeApi())).then(async (client) => ({
      tools: (await client.listTools()).tools,
      instructions: client.getInstructions(),
    }));
    expect(tools.map((tool) => tool.name).sort()).toEqual([...READS, ...WRITES].sort());
    for (const tool of tools) {
      expect([tool.name, typeof tool.title, (tool.description ?? "").length > 20]).toEqual([tool.name, "string", true]);
      expect([tool.name, tool.inputSchema.type, tool.outputSchema?.type]).toEqual([tool.name, "object", "object"]);
    }
    expect(instructions).toBe(INSTRUCTIONS);
  });

  it("marks reads and checks read-only, writes not (none destructive, none open-world); publish and assign idempotent", async () => {
    const { tools } = await (await connect(readySession(fakeApi()))).listTools();
    for (const tool of tools) {
      const read = READS.includes(tool.name);
      expect([tool.name, tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint, tool.annotations?.openWorldHint]).toEqual([tool.name, read, false, false]);
    }
    const idempotent = tools.filter((tool) => !READS.includes(tool.name) && tool.annotations?.idempotentHint === true).map((tool) => tool.name);
    expect(idempotent.sort()).toEqual(["assign_version", "publish_configuration_version"]);
  });

  it("offers no tool that answers a fleet's install command (it holds the fleet's credentials)", async () => {
    const { tools } = await (await connect(readySession(fakeApi()))).listTools();
    expect(tools.some((tool) => /install/.test(tool.name))).toBe(false);
    expect(INSTRUCTIONS.includes("telflo fleet install")).toBe(true);
  });

  it("keeps its instructions to 60 lines", () => {
    expect(INSTRUCTIONS.split("\n").length).toBeLessThanOrEqual(60);
  });

  it("answers every tool with the login's problem when it has no usable login", async () => {
    const client = await connect({ kind: "unusable", problem: new LoginError("Not logged in: run telflo login (or set TELFLO_TOKEN).", "auth") });
    for (const name of ["whoami", "list_configurations"]) {
      const answer = await call(client, name);
      expect(answer.isError).toBe(true);
      expect(answer.structured).toEqual({ error: { message: "Not logged in: run telflo login (or set TELFLO_TOKEN).", code: "login_auth", status: null } });
    }
  });

  it("refuses arguments its input schema doesn't take, before any call", async () => {
    const api = fakeApi();
    const client = await connect(readySession(api));
    const answer = await call(client, "get_configuration", { configuration_id: "prod" });
    expect(answer.isError).toBe(true);
    expect(api.configurations.get).not.toHaveBeenCalled();
  });
});
