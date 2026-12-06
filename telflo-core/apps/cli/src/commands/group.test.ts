import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { refusal, useFakeApi } from "../../tests/fake-api.js";
import { runCli, type CliRun } from "../../tests/run-cli.js";
import { deleteCredentials, saveCredentials } from "../credentials.js";
import { NO_GROUP_SERVES_MESSAGE, NOT_PUBLISHED_MESSAGE, SEVERAL_SERVING_MESSAGE } from "../output.js";
import { NO_GROUPS_MESSAGE, NODE_ROLE_ON_CREATE_MESSAGE } from "./group.js";

/*
 * telflo group list|create|assign against a fake TelfloApi; createGroup and
 * assignVersion run as they are over it. Tokens are made at run time and
 * checked with boolean canaries only.
 */

const SERVER = "https://telflo.example";
const ORG = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const FLEET = "3e1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
const GROUP = "4f2a3b5c-6d7e-4f80-9bac-1d2e3f4a5b6c";
const OTHER_GROUP = "5a3b4c6d-7e8f-4091-8cbd-2e3f4a5b6c7d";
const CONFIG = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";
const AT = "2026-10-26T00:00:00.000Z";

const fake = useFakeApi();
let token: string;

function group(overrides: Record<string, unknown> = {}) {
  return {
    id: GROUP,
    fleetId: FLEET,
    name: "Default",
    isDefault: true,
    role: null,
    namespace: null,
    replicas: null,
    assignedPublishedVersionId: null,
    configurationId: null,
    versionNumber: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

function configuration(latestPublishedVersionNumber: number | null) {
  return {
    id: CONFIG,
    name: "prod",
    description: "",
    organizationId: ORG,
    updatedAt: AT,
    latestVersionNumber: 4,
    latestPublishedVersionNumber,
  };
}

async function cli(args: readonly string[]): Promise<CliRun> {
  const ran = await runCli(args);
  expect([ran.stdout, ran.stderr].some((text) => text.includes(token))).toBe(false);
  return ran;
}

beforeEach(() => {
  token = `tf_${randomBytes(32).toString("base64url")}`;
  deleteCredentials();
  saveCredentials({ version: 1, server: SERVER, token, kind: "person", tokenName: "laptop", organizationId: ORG });
});

describe("telflo group list", () => {
  it("lists the fleet's groups, the id canonicalized; --json is the list", async () => {
    fake.api.fleets.listGroups.mockResolvedValue({ items: [group()], nextCursor: null } as never);
    const result = await cli(["group", "list", "--fleet", FLEET.toUpperCase()]);
    expect(result.code).toBe(0);
    expect(fake.api.fleets.listGroups).toHaveBeenCalledWith(FLEET);
    expect(result.stdout.split("\n")[0]).toMatch(/^id\s+name\s+isDefault\s+configurationId\s+versionNumber\s+replicas\s+namespace\s+role$/);
    expect(result.stdout.includes(GROUP) && result.stdout.includes("Default")).toBe(true);
    expect(JSON.parse((await cli(["--json", "group", "list", "--fleet", FLEET])).stdout)).toEqual([group()]);
  });

  it("says so for no groups, and refuses a missing or malformed --fleet before the login is read (exit 2)", async () => {
    fake.api.fleets.listGroups.mockResolvedValue({ items: [], nextCursor: null } as never);
    expect((await cli(["group", "list", "--fleet", FLEET])).stdout).toBe(`${NO_GROUPS_MESSAGE}\n`);
    deleteCredentials();
    expect((await cli(["group", "list", "--fleet", "prod"])).code).toBe(2);
    expect((await cli(["group", "list"])).code).toBe(2);
  });
});

describe("telflo group create", () => {
  it("creates the group on the highest published version, and says which", async () => {
    fake.api.configurations.get.mockResolvedValue(configuration(3));
    fake.api.fleets.createGroup.mockResolvedValue(group({ id: OTHER_GROUP, name: "gateways", isDefault: false, configurationId: CONFIG, versionNumber: 3 }) as never);
    const result = await cli(["group", "create", "--fleet", FLEET, "--config", CONFIG, "--name", "gateways", "--role", "gateway", "--replicas", "2"]);
    expect(result.code).toBe(0);
    expect(fake.api.fleets.createGroup).toHaveBeenCalledWith(FLEET, {
      name: "gateways",
      configurationId: CONFIG,
      versionNumber: 3,
      replicas: 2,
      role: "gateway",
    });
    expect(result.stdout).toBe(`Created group ${OTHER_GROUP} serving v3 (the highest published).\n`);
  });

  it("sends --version as given, with no read of the configuration; --json is the workflow's result", async () => {
    const made = group({ id: OTHER_GROUP, name: "edge", isDefault: false, configurationId: CONFIG, versionNumber: 2 });
    fake.api.fleets.createGroup.mockResolvedValue(made as never);
    const result = await cli(["--json", "group", "create", "--fleet", FLEET, "--config", CONFIG, "--name", "edge", "--version", "2"]);
    expect(fake.api.configurations.get).not.toHaveBeenCalled();
    expect(JSON.parse(result.stdout)).toEqual({ group: made, versionNumber: 2, chosen: "given" });
  });

  it("refuses --role node, a missing --name and a malformed id before the login is read (exit 2)", async () => {
    deleteCredentials();
    const node = await cli(["group", "create", "--fleet", FLEET, "--config", CONFIG, "--name", "x", "--role", "node"]);
    expect(node.code).toBe(2);
    expect(node.stderr).toBe(`error: ${NODE_ROLE_ON_CREATE_MESSAGE(FLEET)}\n`);
    expect((await cli(["group", "create", "--fleet", FLEET, "--config", CONFIG])).code).toBe(2);
    expect((await cli(["group", "create", "--fleet", "prod", "--config", CONFIG, "--name", "x"])).code).toBe(2);
    expect(fake.clients).toHaveLength(0);
  });

  it("says to publish first when nothing is published (exit 4), and passes the API's refusals on", async () => {
    fake.api.configurations.get.mockResolvedValue(configuration(null));
    const unpublished = await cli(["group", "create", "--fleet", FLEET, "--config", CONFIG, "--name", "x"]);
    expect(unpublished.code).toBe(4);
    expect(unpublished.stderr).toBe(`error: ${NOT_PUBLISHED_MESSAGE(CONFIG)}\n`);
    fake.api.fleets.createGroup.mockRejectedValue(refusal(409, "collector_group_name_taken", "A group with this name exists."));
    const taken = await cli(["--json", "group", "create", "--fleet", FLEET, "--config", CONFIG, "--name", "x", "--version", "2"]);
    expect(taken.code).toBe(1);
    expect(JSON.parse(taken.stderr)).toEqual({ error: { code: "collector_group_name_taken", message: "A group with this name exists.", status: 409 } });
  });
});

describe("telflo group assign", () => {
  it("--group: sends that group the version (a PATCH), no list read", async () => {
    fake.api.fleets.updateGroup.mockResolvedValue(group({ configurationId: CONFIG, versionNumber: 2 }) as never);
    const result = await cli(["group", "assign", "--fleet", FLEET, "--config", CONFIG, "--group", GROUP.toUpperCase(), "--version", "2", "--namespace", "otel"]);
    expect(result.code).toBe(0);
    expect(fake.api.fleets.listGroups).not.toHaveBeenCalled();
    expect(fake.api.fleets.updateGroup).toHaveBeenCalledWith(FLEET, GROUP, { configurationId: CONFIG, versionNumber: 2, namespace: "otel" });
    expect(result.stdout).toBe(`Group ${GROUP} now serves v2.\n`);
  });

  it("without --group: the group serving the configuration, else the fleet's free Default group, and says which", async () => {
    fake.api.configurations.get.mockResolvedValue(configuration(3));
    fake.api.fleets.listGroups.mockResolvedValue({
      items: [group(), group({ id: OTHER_GROUP, name: "gateways", isDefault: false, configurationId: CONFIG.toUpperCase(), versionNumber: 2 })],
      nextCursor: null,
    } as never);
    fake.api.fleets.updateGroup.mockResolvedValue(group({ id: OTHER_GROUP, name: "gateways", isDefault: false, configurationId: CONFIG, versionNumber: 3 }) as never);
    const serving = await cli(["group", "assign", "--fleet", FLEET, "--config", CONFIG]);
    expect(serving.code).toBe(0);
    expect(fake.api.fleets.updateGroup).toHaveBeenLastCalledWith(FLEET, OTHER_GROUP, { configurationId: CONFIG, versionNumber: 3 });
    expect(serving.stdout).toBe(`Group ${OTHER_GROUP} (the group serving this configuration) now serves v3 (the highest published).\n`);

    fake.api.fleets.listGroups.mockResolvedValue({ items: [group()], nextCursor: null } as never);
    fake.api.fleets.updateGroup.mockResolvedValue(group({ configurationId: CONFIG, versionNumber: 3 }) as never);
    const json = await cli(["--json", "group", "assign", "--fleet", FLEET, "--config", CONFIG]);
    expect(fake.api.fleets.updateGroup).toHaveBeenLastCalledWith(FLEET, GROUP, { configurationId: CONFIG, versionNumber: 3 });
    expect(JSON.parse(json.stdout)).toMatchObject({ versionNumber: 3, chosen: "latestPublished", groupChosen: "default" });
  });

  it("several groups serving is exit 2 listing them; none and a busy Default group is exit 2 naming the way on", async () => {
    fake.api.configurations.get.mockResolvedValue(configuration(3));
    fake.api.fleets.listGroups.mockResolvedValue({
      items: [
        group({ configurationId: CONFIG, versionNumber: 2 }),
        group({ id: OTHER_GROUP, name: "gateways", isDefault: false, configurationId: CONFIG, versionNumber: 2 }),
      ],
      nextCursor: null,
    } as never);
    const several = await cli(["--json", "group", "assign", "--fleet", FLEET, "--config", CONFIG]);
    expect(several.code).toBe(2);
    expect(JSON.parse(several.stderr)).toEqual({
      error: { code: "collector_group_ambiguous", message: SEVERAL_SERVING_MESSAGE([GROUP, OTHER_GROUP]), status: null },
    });
    fake.api.fleets.listGroups.mockResolvedValue({
      items: [group({ configurationId: "7e8f9a0b-1c2d-4e3f-8a4b-5c6d7e8f9a0b", versionNumber: 1 })],
      nextCursor: null,
    } as never);
    const none = await cli(["group", "assign", "--fleet", FLEET, "--config", CONFIG]);
    expect(none.code).toBe(2);
    expect(none.stderr).toBe(`error: ${NO_GROUP_SERVES_MESSAGE(FLEET)}\n`);
    expect(fake.api.fleets.updateGroup).not.toHaveBeenCalled();
  });

  it("refuses a malformed id before the login is read (exit 2); a version not published is the API's 422", async () => {
    deleteCredentials();
    expect((await cli(["group", "assign", "--fleet", FLEET, "--config", CONFIG, "--group", "default"])).code).toBe(2);
    expect(fake.clients).toHaveLength(0);
    saveCredentials({ version: 1, server: SERVER, token, kind: "person", tokenName: "laptop", organizationId: ORG });
    fake.api.fleets.updateGroup.mockRejectedValue(refusal(422, "configuration_version_not_published", "That version isn't published."));
    const refused = await cli(["group", "assign", "--fleet", FLEET, "--config", CONFIG, "--group", GROUP, "--version", "4"]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toBe("error: That version isn't published.\n");
  });
});
