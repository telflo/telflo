import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BodyOf } from "@telflo/client";
import { refusal, useFakeApi } from "../../tests/fake-api.js";
import { runCli } from "../../tests/run-cli.js";
import { deleteCredentials, saveCredentials } from "@telflo/login";
import { NO_GROUP_MESSAGE } from "../ops/fleets.js";
import { NO_FLEETS_MESSAGE } from "./fleet.js";

/*
 * telflo fleet list|create|install: what each asks of a fake TelfloApi, and
 * its output. Install's command is a SECRET: it is made at run time
 * and checked with boolean canaries only (on stdout exactly once, never on
 * stderr, never in an error).
 */

const SERVER = "https://telflo.example";
const ORG = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const FLEET = "3e1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b";
const GROUP = "4f2a3b5c-6d7e-4f80-9bac-1d2e3f4a5b6c";

const fake = useFakeApi();
let token: string;
/** The install command the stub answers: a fresh secret each test. */
let command: string;

const fleet = { id: FLEET, label: "prod-edge", type: "server", status: "active", createdAt: "2026-10-26T00:00:00.000Z" };
const installReply = (platform: string, expiresAt: string | null = null) => ({
  fleetId: FLEET,
  fleetType: platform === "kubernetes" ? "kubernetes-supervisor" : "server",
  platform,
  groupId: GROUP,
  groupName: "Default",
  command,
  notes: ["Set BACKEND_API_KEY before you run it."],
  expiresAt,
});

/** How many times `needle` is in `text` (a count: never the text). */
const countOf = (text: string, needle: string): number => text.split(needle).length - 1;

/** Every install command's body, in order. */
const bodies = (): unknown[] => fake.api.fleets.createInstallCommand.mock.calls.map((call) => call[1]);
/** Every fleet create's body, in order. */
const created = (): unknown[] => fake.api.fleets.create.mock.calls.map((call) => call[0]);

beforeEach(() => {
  token = `tf_${randomBytes(32).toString("base64url")}`;
  command = `docker run -e OPAMP_TOKEN='${randomBytes(32).toString("base64url")}' ghcr.io/telflo/telflo/collector:0.162.0`;
  deleteCredentials();
  saveCredentials({ version: 1, server: SERVER, token, kind: "person", tokenName: "laptop", organizationId: ORG });
  fake.api.fleets.listAll.mockResolvedValue([fleet] as never);
  fake.api.fleets.create.mockImplementation(async (body: BodyOf<"createFleet">) => ({
    id: FLEET,
    label: body.label,
    type: body.type,
    tokenId: GROUP,
    tokenExpiresAt: null,
  }) as never);
  fake.api.fleets.createInstallCommand.mockImplementation(async (_fleetId: string, body: BodyOf<"createInstallCommand">) =>
    installReply(body.platform, body.platform === "docker" ? null : "2026-10-27T00:00:00.000Z") as never,
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("telflo fleet list", () => {
  it("prints every fleet (listAll) as a table, the person's organization named", async () => {
    const result = await runCli(["fleet", "list"]);
    expect(result.code).toBe(0);
    expect(result.stdout.split("\n")[0]).toBe("id                                    label      type    status  createdAt");
    expect(result.stdout.includes(FLEET) && result.stdout.includes("prod-edge")).toBe(true);
    expect(fake.api.fleets.listAll).toHaveBeenCalledTimes(1);
    expect(await (fake.clients[0]?.organizationId as () => Promise<string | undefined>)()).toBe(ORG);
  });

  it("prints the array with --json, and No fleets. for none", async () => {
    expect(JSON.parse((await runCli(["--json", "fleet", "list"])).stdout)).toEqual([fleet]);
    fake.api.fleets.listAll.mockResolvedValue([]);
    expect((await runCli(["fleet", "list"])).stdout === `${NO_FLEETS_MESSAGE}\n`).toBe(true);
  });

  it("exits 3 when not logged in", async () => {
    deleteCredentials();
    expect((await runCli(["fleet", "list"])).code).toBe(3);
  });
});

describe("telflo fleet create", () => {
  it("creates the fleet and prints its id and token id, then the next steps: assign a version, then install for its type", async () => {
    const result = await runCli(["fleet", "create", "--label", "edge", "--type", "kubernetes-supervisor", "--expires-in", "1y"]);
    expect(result.code).toBe(0);
    expect(created()).toEqual([{ label: "edge", type: "kubernetes-supervisor", expiresIn: "1y" }]);
    const steps = (platform: string): string =>
      [
        `Created fleet "edge" (${FLEET}). Connection token id: ${GROUP}.`,
        "Next, assign a published version to its Default group (group list shows its id), then install a collector:",
        `  telflo group list --fleet ${FLEET}`,
        `  telflo group assign --fleet ${FLEET} --group <group-id> --config <configuration-id> --version <n>`,
        `  telflo fleet install ${FLEET} --platform ${platform}`,
        "",
      ].join("\n");
    expect(result.stdout === steps("kubernetes")).toBe(true);
    expect((await runCli(["fleet", "create", "--label", "edge", "--type", "server"])).stdout === steps("docker")).toBe(true);
    const server = await runCli(["--json", "fleet", "create", "--label", "edge", "--type", "server"]);
    expect(JSON.parse(server.stdout)).toEqual({ id: FLEET, label: "edge", type: "server", tokenId: GROUP, tokenExpiresAt: null });
    expect(created()[2]).toEqual({ label: "edge", type: "server" });
  });

  it("strips control characters from the fleet's label", async () => {
    const result = await runCli(["fleet", "create", "--label", "\u001b]0;edge\u0007", "--type", "server"]);
    expect(result.code).toBe(0);
    expect(result.stdout.startsWith('Created fleet "]0;edge" (')).toBe(true);
  });

  it("refuses an unknown type (server-supervisor), an unknown expiry and a missing type before any call (exit 2)", async () => {
    for (const args of [
      ["--label", "edge", "--type", "server-supervisor"],
      ["--label", "edge", "--type", "server", "--expires-in", "3y"],
      ["--label", "edge"],
    ]) {
      expect((await runCli(["fleet", "create", ...args])).code).toBe(2);
    }
    expect(fake.clients).toHaveLength(0);
  });

  it("a read token's refusal is exit 3; a taken label is the API's words, exit 1", async () => {
    fake.api.fleets.create.mockRejectedValue(refusal(403, "insufficient_access", "This token can't make changes."));
    expect((await runCli(["fleet", "create", "--label", "edge", "--type", "server"])).code).toBe(3);
    fake.api.fleets.create.mockRejectedValue(refusal(409, "fleet_label_taken", "A fleet with this label exists."));
    const taken = await runCli(["--json", "fleet", "create", "--label", "edge", "--type", "server"]);
    expect(taken.code).toBe(1);
    expect(JSON.parse(taken.stderr)).toEqual({ error: { code: "fleet_label_taken", message: "A fleet with this label exists.", status: 409 } });
  });
});

describe("telflo fleet install (the command is a secret)", () => {
  it("docker: the command once on stdout, alone; the notes on stderr; the flags sent to the canonical fleet", async () => {
    const result = await runCli(["fleet", "install", FLEET, "--platform", "docker", "--display-name", "web-1", "--env", "API_KEY=k", "--env", "B=x=y"]);
    expect(result.code).toBe(0);
    expect(bodies()).toEqual([
      {
        platform: "docker",
        displayName: "web-1",
        env: [
          { name: "API_KEY", value: "k" },
          { name: "B", value: "x=y" },
        ],
      },
    ]);
    expect(result.stdout === `${command}\n`).toBe(true);
    expect(countOf(result.stdout, command) === 1).toBe(true);
    expect(result.stderr.includes(command)).toBe(false);
    expect(result.stderr.includes(`group "Default" (${GROUP})`)).toBe(true);
    expect(result.stderr.includes("# Set BACKEND_API_KEY before you run it.")).toBe(true);
    expect(result.stderr.includes("link works until")).toBe(false);
    expect(fake.api.fleets.createInstallCommand.mock.calls[0]?.[0]).toBe(FLEET);
  });

  it("linux: arch, rootPath and systemd sent only when given (the API defaults them); the link's expiry noted", async () => {
    const defaults = await runCli(["fleet", "install", FLEET, "--platform", "linux"]);
    expect(defaults.code).toBe(0);
    const given = await runCli([
      "fleet",
      "install",
      FLEET,
      "--platform",
      "linux",
      "--group",
      GROUP.toUpperCase(),
      "--arch",
      "arm64",
      "--root-path",
      "/opt/otel",
      "--no-systemd",
    ]);
    expect(given.code).toBe(0);
    expect(bodies()).toEqual([
      { platform: "linux" },
      { platform: "linux", groupId: GROUP, arch: "arm64", rootPath: "/opt/otel", systemd: false },
    ]);
    expect(given.stderr.includes("# The command's link works until 2026-10-27T00:00:00.000Z.")).toBe(true);
    expect(countOf(given.stdout, command) === 1 && !given.stderr.includes(command)).toBe(true);
  });

  it("kubernetes: the group only", async () => {
    const result = await runCli(["fleet", "install", FLEET, "--platform", "kubernetes", "--group", GROUP]);
    expect(result.code).toBe(0);
    expect(bodies()).toEqual([{ platform: "kubernetes", groupId: GROUP }]);
    expect(countOf(result.stdout, command) === 1).toBe(true);
  });

  it("strips control characters from the reply's words on stderr, the command left byte-exact", async () => {
    fake.api.fleets.createInstallCommand.mockResolvedValue({ ...installReply("docker"), groupName: "\u001b[2JDefault", notes: ["\u009b31mSet it\u0007"] } as never);
    const result = await runCli(["fleet", "install", FLEET, "--platform", "docker"]);
    expect(result.code).toBe(0);
    // eslint-disable-next-line no-control-regex -- the check is "no control character but the newline"
    expect(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(result.stderr)).toBe(false);
    expect(result.stderr.includes('group "[2JDefault"') && result.stderr.includes("# 31mSet it\n")).toBe(true);
    expect(result.stdout === `${command}\n`).toBe(true);
  });

  it("--json prints the whole reply to stdout once, nothing on stderr", async () => {
    const result = await runCli(["--json", "fleet", "install", FLEET, "--platform", "docker"]);
    expect(result.code).toBe(0);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed.command === command).toBe(true);
    expect({ ...parsed, command: undefined }).toEqual({ ...installReply("docker"), command: undefined });
    expect(countOf(result.stdout, JSON.stringify(command)) === 1).toBe(true);
    expect(result.stderr === "").toBe(true);
  });

  it("refuses an unknown platform, linux's flags elsewhere, a malformed --env or fleet id, before any call (exit 2)", async () => {
    for (const args of [
      [FLEET, "--platform", "windows"],
      [FLEET],
      [FLEET, "--platform", "docker", "--arch", "arm64"],
      [FLEET, "--platform", "docker", "--no-systemd"],
      [FLEET, "--platform", "linux", "--arch", "s390x"],
      [FLEET, "--platform", "kubernetes", "--display-name", "x"],
      [FLEET, "--platform", "docker", "--env", "NOPE"],
      [FLEET, "--platform", "docker", "--group", "default"],
      ["prod", "--platform", "docker"],
    ]) {
      const result = await runCli(["fleet", "install", ...args]);
      expect(result.code).toBe(2);
    }
    expect(fake.clients).toHaveLength(0);
  });

  it("refuses a usage error before the login is read: logged out, it is exit 2, not 3", async () => {
    deleteCredentials();
    for (const args of [
      [FLEET, "--platform", "docker", "--arch", "arm64"],
      [FLEET, "--platform", "kubernetes", "--display-name", "x"],
      [FLEET, "--platform", "docker", "--env", "NOPE"],
      [FLEET, "--platform", "docker", "--group", "default"],
    ]) {
      expect((await runCli(["fleet", "install", ...args])).code).toBe(2);
    }
    expect((await runCli(["fleet", "install", FLEET, "--platform", "docker"])).code).toBe(3);
    expect(fake.clients).toHaveLength(0);
  });

  it("a group-less Kubernetes fleet says to run telflo group assign; a read token is exit 3; neither prints a command", async () => {
    fake.api.fleets.createInstallCommand.mockRejectedValue(
      refusal(422, "collector_group_required", "This fleet has several groups: name the group to install in groupId.", { groupIds: [] }),
    );
    const none = await runCli(["fleet", "install", FLEET, "--platform", "kubernetes"]);
    expect(none.code).toBe(1);
    expect(none.stderr === `error: ${NO_GROUP_MESSAGE}\n`).toBe(true);
    expect(none.stdout === "").toBe(true);
    const json = await runCli(["--json", "fleet", "install", FLEET, "--platform", "kubernetes"]);
    expect(json.stdout.includes(command) || json.stderr.includes(command)).toBe(false);
    expect(JSON.parse(json.stderr)).toEqual({ error: { code: "collector_group_required", message: NO_GROUP_MESSAGE, status: 422 } });

    fake.api.fleets.createInstallCommand.mockRejectedValue(refusal(403, "insufficient_access", "Read only."));
    const read = await runCli(["fleet", "install", FLEET, "--platform", "docker"]);
    expect(read.code).toBe(3);
    expect(read.stdout === "").toBe(true);
  });
});
