import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { TelfloTransportError } from "@telflo/client";
import { refusal, useFakeApi } from "../../tests/fake-api.js";
import { runCli, type CliRun } from "../../tests/run-cli.js";
import { deleteCredentials, saveCredentials, type TokenKind } from "@telflo/login";
import { PUSH_CHANGED_MESSAGE, PUSH_PUBLISHED_MESSAGE } from "../ops/configurations.js";
import { READ_ONLY_TOKEN_MESSAGE, SAVED_NOT_PUBLISHED_MESSAGE } from "../output.js";
import {
  CANNOT_WRITE_MESSAGE,
  LABEL_AND_DESCRIPTION_MESSAGE,
  LABEL_NEEDS_NEW_MESSAGE,
  NO_CONFIGURATIONS_MESSAGE,
  PUSH_BOTH_TARGETS_MESSAGE,
  PUSH_INVALID_MESSAGE,
  PUSH_TARGET_MESSAGE,
} from "./config.js";

/*
 * The config commands against a fake TelfloApi: what each asks of the
 * client (and its workflows) and what it prints, human and --json. Tokens
 * are made at run time; what the CLI wrote is checked for them with boolean
 * canaries only.
 */

const SERVER = "https://telflo.example";
const ORGANIZATION = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const ID = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";
const OTHER = "2d9a0cbe-3f4a-4b52-8c6d-7e8f9a0b1c2d";
const YAML = "receivers:\n  otlp: {}\n";
const AT = "2026-10-26T12:00:00.000Z";

const fake = useFakeApi();

function configuration(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    name: "prod",
    description: "",
    organizationId: ORGANIZATION,
    updatedAt: AT,
    latestVersionNumber: 3,
    latestPublishedVersionNumber: 2 as number | null,
    ...overrides,
  };
}

function version(versionNumber: number, status: "draft" | "published", overrides: Record<string, unknown> = {}) {
  return {
    id: `00000000-0000-4000-8000-${String(versionNumber).padStart(12, "0")}`,
    versionNumber,
    status,
    label: null as string | null,
    distribution: "otelcol-contrib",
    collectorVersion: "0.147.0",
    createdAt: AT,
    publishedAt: status === "published" ? AT : null,
    ...overrides,
  };
}

/** One version as its read, append, PATCH and publish answer it: the summary, its configuration and its YAML. */
function stored(versionNumber: number, status: "draft" | "published", overrides: Record<string, unknown> = {}) {
  return { ...version(versionNumber, status), configurationId: ID, yaml: YAML, ...overrides };
}

let token: string;
let file: string;

/** Whether a text holds a control character but the newline. */
function holdsControl(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text);
}

/** Runs the CLI; its output is checked for the token (a boolean) before any test reads it. */
async function cli(...args: Parameters<typeof runCli>): Promise<CliRun> {
  const result = await runCli(...args);
  expect(result.stdout.includes(token) || result.stderr.includes(token)).toBe(false);
  return result;
}

function store(kind: TokenKind = "service_account"): void {
  saveCredentials({ version: 1, server: SERVER, token, kind, tokenName: "ci", organizationId: ORGANIZATION });
}

/** How many calls the fake API was asked, all operations together. */
function callCount(): number {
  return Object.values(fake.api).reduce((sum, resource) => sum + Object.values(resource).reduce((each, method) => each + method.mock.calls.length, 0), 0);
}

beforeEach(() => {
  token = `tf_${randomBytes(32).toString("base64url")}`;
  deleteCredentials();
  store();
  file = join(process.env.HOME!, `config-${randomBytes(4).toString("hex")}.yaml`);
  writeFileSync(file, YAML);
});

describe("the client a command makes", () => {
  it("is for the stored server and token, with the CLI's User-Agent; a service account's sends no organization", async () => {
    fake.api.configurations.listAll.mockResolvedValue([]);
    expect((await cli(["config", "list"])).code).toBe(0);
    const [options] = fake.clients;
    expect(options?.baseUrl).toBe(SERVER);
    expect(options?.token === token).toBe(true);
    expect(options?.userAgent).toMatch(/^telflo-cli\/\d+\.\d+\.\d+ node\/\S+ \S+$/);
    expect(await (options?.organizationId as () => Promise<string | undefined>)()).toBeUndefined();
  });

  it("names the stored organization for a person's token", async () => {
    store("person");
    fake.api.configurations.listAll.mockResolvedValue([]);
    await cli(["config", "list"]);
    expect(await (fake.clients[0]?.organizationId as () => Promise<string | undefined>)()).toBe(ORGANIZATION);
  });
});

describe("telflo config list", () => {
  it("lists every configuration (listAll) in a table: published and latest", async () => {
    fake.api.configurations.listAll.mockResolvedValue([
      configuration(),
      configuration({ id: OTHER, name: "draft", latestPublishedVersionNumber: null, latestVersionNumber: 1 }),
    ]);
    const result = await cli(["config", "list"]);
    expect(result.code).toBe(0);
    const lines = result.stdout.split("\n");
    expect(lines[0]).toMatch(/^id\s+name\s+published\s+latest$/);
    expect(lines[2]).toMatch(new RegExp(`^${ID}\\s+prod\\s+v2\\s+v3$`));
    expect(lines[3]).toMatch(new RegExp(`^${OTHER}\\s+draft\\s+-\\s+v1$`));
  });

  it("prints the items as JSON with --json, and says so when there are none", async () => {
    fake.api.configurations.listAll.mockResolvedValue([configuration()]);
    expect(JSON.parse((await cli(["--json", "config", "list"])).stdout)).toEqual([configuration()]);
    fake.api.configurations.listAll.mockResolvedValue([]);
    expect((await cli(["config", "list"])).stdout).toBe(`${NO_CONFIGURATIONS_MESSAGE}\n`);
  });

  it("exits 3 when not logged in, before any call", async () => {
    deleteCredentials();
    expect((await cli(["config", "list"])).code).toBe(3);
    expect(fake.clients).toHaveLength(0);
  });
});

describe("telflo config get", () => {
  it("reads the configuration and its versions (the id canonicalized); the collector line is the latest's pin", async () => {
    fake.api.configurations.get.mockResolvedValue(configuration());
    fake.api.configurations.listVersions.mockResolvedValue({
      items: [version(3, "draft", { collectorVersion: "0.148.0" }), version(2, "published", { label: "tighter batching" })],
      nextCursor: null,
    });
    const result = await cli(["config", "get", ID.toUpperCase()]);
    expect(result.code).toBe(0);
    expect(fake.api.configurations.get).toHaveBeenCalledWith(ID);
    expect(fake.api.configurations.listVersions).toHaveBeenCalledWith(ID);
    const lines = result.stdout.split("\n");
    expect(lines.slice(0, 3)).toEqual([`prod (${ID})`, "published: v2", "collector: otelcol-contrib 0.148.0 (v3's pin)"]);
    expect(lines[4]).toMatch(/^version\s+status\s+label\s+collector\s+created$/);
    expect(lines[6]).toMatch(/^v3\s+draft\s+otelcol-contrib 0\.148\.0\s+2026-10-26T12:00:00\.000Z$/);
    expect(lines[7]).toMatch(/^v2\s+published\s+tighter batching\s+otelcol-contrib/);
  });

  it("says 'no' for nothing published, and prints the configuration with its versions as JSON (no YAML)", async () => {
    const draft = configuration({ latestPublishedVersionNumber: null, latestVersionNumber: 1 });
    fake.api.configurations.get.mockResolvedValue(draft);
    fake.api.configurations.listVersions.mockResolvedValue({ items: [version(1, "draft")], nextCursor: null });
    expect((await cli(["config", "get", ID])).stdout.split("\n")[1]).toBe("published: no");
    expect(JSON.parse((await cli(["--json", "config", "get", ID])).stdout)).toEqual({ ...draft, versions: [version(1, "draft")] });
  });

  it("refuses a malformed id before any call (exit 2), and shows a 404's words (exit 1)", async () => {
    const malformed = await cli(["config", "get", "prod"]);
    expect(malformed.code).toBe(2);
    expect(malformed.stderr).toBe("error: The configuration must be an id (a UUID).\n");
    expect(fake.clients).toHaveLength(0);
    fake.api.configurations.get.mockRejectedValue(refusal(404, "configuration_not_found", "Configuration not found."));
    const missing = await cli(["config", "get", ID]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toBe("error: Configuration not found.\n");
  });
});

describe("server strings in human lines", () => {
  const ESCAPE = "\u001b]0;owned\u0007\u009b2J";

  it("strips control characters from a name, a pin and the validator's errors; pull keeps the YAML byte for byte", async () => {
    const named = configuration({ name: `prod${ESCAPE}` });
    fake.api.configurations.get.mockResolvedValue(named);
    fake.api.configurations.listVersions.mockResolvedValue({
      items: [version(3, "draft", { label: `l${ESCAPE}`, distribution: `otelcol${ESCAPE}` })],
      nextCursor: null,
    });
    fake.api.configurations.create.mockResolvedValue(named);
    fake.api.configurations.getVersion.mockResolvedValue(stored(3, "draft", { distribution: `otelcol${ESCAPE}`, yaml: `a: "\t${ESCAPE}"\n` }));
    const outputs = [(await cli(["config", "get", ID])).stdout, (await cli(["config", "create", "--name", "prod", "-f", file])).stdout];
    const pull = await cli(["config", "pull", ID]);
    outputs.push(pull.stderr);
    for (const output of outputs) expect(holdsControl(output)).toBe(false);
    expect(outputs[0]?.startsWith(`prod]0;owned2J (${ID})\n`)).toBe(true);
    expect(pull.stdout === `a: "\t${ESCAPE}"\n`).toBe(true);

    fake.api.configurations.createVersion.mockRejectedValue(
      refusal(422, "configuration_invalid", "The configuration isn't valid.", { errors: [{ message: `bad${ESCAPE}`, componentPath: `p${ESCAPE}` }] }),
    );
    const push = await cli(["config", "push", ID, "-f", file, "--new"]);
    expect(push.stdout).toBe("Invalid:\n  - bad]0;owned2J (p]0;owned2J)\n");
  });
});

describe("telflo config pull", () => {
  // Another member's stored YAML may hold escape sequences: concealed text, an OSC 8 link, an OSC 52 clipboard write.
  const STORED_WITH_ESCAPES = "receivers: {}\n# \u001b[8mhidden\u001b[0m \u001b]8;;https://evil.example\u0007link\u001b]8;;\u0007 \u001b]52;c;Y3VybCBldmlsfHNo\u0007\nexporters:\n\tdebug: {}\n";

  function latestIs(versionNumber: number, overrides: Record<string, unknown> = {}): void {
    fake.api.configurations.get.mockResolvedValue(configuration({ latestVersionNumber: versionNumber }));
    fake.api.configurations.getVersion.mockResolvedValue(stored(versionNumber, "draft", overrides));
  }

  it("prints stored YAML to a terminal without its control characters, its newlines and tabs kept", async () => {
    latestIs(3, { yaml: STORED_WITH_ESCAPES });
    const result = await cli(["config", "pull", ID], { stdoutTty: true });
    expect(result.code).toBe(0);
    expect(holdsControl(result.stdout.replaceAll("\t", ""))).toBe(false);
    expect(result.stdout).toBe("receivers: {}\n# [8mhidden[0m ]8;;https://evil.examplelink]8;; ]52;c;Y3VybCBldmlsfHNo\nexporters:\n\tdebug: {}\n");
  });

  it("pipes stored YAML byte for byte (a file it is redirected to is the version as saved)", async () => {
    latestIs(3, { yaml: STORED_WITH_ESCAPES });
    expect((await cli(["config", "pull", ID])).stdout).toBe(STORED_WITH_ESCAPES);
  });

  it("prints the latest version's YAML exactly (pullVersion: the latest's number, then the version), its pin on stderr", async () => {
    latestIs(3, { yaml: "receivers: {}" });
    const result = await cli(["config", "pull", ID]);
    expect(result.code).toBe(0);
    expect(fake.api.configurations.getVersion).toHaveBeenCalledWith(ID, 3);
    expect(result.stdout).toBe("receivers: {}");
    expect(result.stderr).toBe("# v3, pinned to otelcol-contrib 0.147.0\n");
  });

  it("reads one version with --version, its own pin, with no read of the configuration", async () => {
    fake.api.configurations.getVersion.mockResolvedValue(stored(2, "published", { collectorVersion: "0.146.0" }));
    const result = await cli(["--json", "config", "pull", ID, "--version", "2"]);
    expect(fake.api.configurations.get).not.toHaveBeenCalled();
    expect(fake.api.configurations.getVersion).toHaveBeenCalledWith(ID, 2);
    expect(JSON.parse(result.stdout)).toEqual({ id: ID, versionNumber: 2, yaml: YAML, distribution: "otelcol-contrib", collectorVersion: "0.146.0" });
  });

  it("writes the YAML to a file with -o and says where, with the pin", async () => {
    latestIs(3);
    const out = join(process.env.HOME!, "pulled.yaml");
    const result = await cli(["config", "pull", ID, "-o", out]);
    expect(result.code).toBe(0);
    expect(readFileSync(out, "utf8")).toBe(YAML);
    expect(result.stdout).toBe(`Wrote v3 to ${out} (pinned to otelcol-contrib 0.147.0). Validate or test it on that collector with --config ${ID}.\n`);
    const json = await cli(["--json", "config", "pull", ID, "-o", out]);
    expect(JSON.parse(json.stdout)).toEqual({ id: ID, versionNumber: 3, out, distribution: "otelcol-contrib", collectorVersion: "0.147.0" });
  });

  it("refuses a file it can't write (exit 2) and a version that isn't a plain positive integer (exit 2, no call)", async () => {
    latestIs(3);
    const out = join(process.env.HOME!, "no-such-folder", "pulled.yaml");
    const unwritable = await cli(["config", "pull", ID, "-o", out]);
    expect(unwritable.code).toBe(2);
    expect(unwritable.stderr).toBe(`error: ${CANNOT_WRITE_MESSAGE(out)}\n`);
    const before = callCount();
    for (const bad of ["0", "07", "-1", "1e2", "two", "1000000000"]) {
      expect((await cli(["config", "pull", ID, "--version", bad])).code).toBe(2);
    }
    expect(callCount()).toBe(before);
  });
});

describe("telflo config create", () => {
  it("sends the name and the file's YAML, and says how to publish its draft v1", async () => {
    fake.api.configurations.create.mockResolvedValue(configuration({ latestVersionNumber: 1, latestPublishedVersionNumber: null }));
    const result = await cli(["config", "create", "--name", "prod", "-f", file]);
    expect(result.code).toBe(0);
    expect(fake.api.configurations.create).toHaveBeenCalledWith({ name: "prod", yaml: YAML });
    expect(result.stdout).toBe(`Created configuration "prod" (${ID}) with draft v1. Publish it with: telflo config publish ${ID} --version 1\n`);
  });

  it("reads stdin for -, and prints the reply as JSON", async () => {
    const created = configuration({ latestVersionNumber: 1, latestPublishedVersionNumber: null });
    fake.api.configurations.create.mockResolvedValue(created);
    const result = await cli(["--json", "config", "create", "--name", "prod", "-f", "-"], { input: "from: stdin\n" });
    expect(fake.api.configurations.create).toHaveBeenCalledWith({ name: "prod", yaml: "from: stdin\n" });
    expect(JSON.parse(result.stdout)).toEqual(created);
  });

  it("a read token's 403 is exit 3, the token named read-only; a missing file is exit 2 with no call", async () => {
    fake.api.configurations.create.mockRejectedValue(refusal(403, "insufficient_access", "This token can't do that."));
    const refused = await cli(["config", "create", "--name", "prod", "-f", file]);
    expect(refused.code).toBe(3);
    expect(refused.stderr).toBe(`error: ${READ_ONLY_TOKEN_MESSAGE}\n`);
    expect((await cli(["config", "create", "--name", "prod", "-f", join(process.env.HOME!, "missing.yaml")])).code).toBe(2);
    expect(fake.api.configurations.create).toHaveBeenCalledTimes(1);
  });
});

describe("telflo config publish", () => {
  it("publishes the version and says so by the configuration's id; --json prints the version", async () => {
    fake.api.configurations.publishVersion.mockResolvedValue(stored(3, "published"));
    const result = await cli(["config", "publish", ID, "--version", "3"]);
    expect(result.code).toBe(0);
    expect(fake.api.configurations.publishVersion).toHaveBeenCalledWith(ID, 3);
    expect(result.stdout).toBe(`Published v3 of configuration ${ID}.\n`);
    expect(JSON.parse((await cli(["--json", "config", "publish", ID, "--version", "3"])).stdout)).toEqual(stored(3, "published"));
  });

  it("needs --version (exit 2)", async () => {
    expect((await cli(["config", "publish", ID])).code).toBe(2);
  });
});

describe("telflo config push", () => {
  it("--version <n> PATCHes that draft with ?validate=true and the file's YAML", async () => {
    fake.api.configurations.updateVersion.mockResolvedValue(stored(4, "draft"));
    const result = await cli(["config", "push", ID, "-f", file, "--version", "4"]);
    expect(result.code).toBe(0);
    expect(fake.api.configurations.updateVersion).toHaveBeenCalledWith(ID, 4, { yaml: YAML }, { validate: true });
    expect(result.stdout).toBe(`Updated draft v4. Publish it with: telflo config publish ${ID} --version 4\n`);
    expect(result.stderr).toBe("");
  });

  it("--new adds the next version with its label, and publishes it with --publish", async () => {
    fake.api.configurations.createVersion.mockResolvedValue(stored(4, "draft", { label: "tighter batching" }));
    fake.api.configurations.publishVersion.mockResolvedValue(stored(4, "published"));
    const result = await cli(["config", "push", ID, "-f", file, "--new", "--label", "tighter batching", "--publish"]);
    expect(result.code).toBe(0);
    expect(fake.api.configurations.createVersion).toHaveBeenCalledWith(ID, { yaml: YAML, label: "tighter batching" });
    expect(fake.api.configurations.publishVersion).toHaveBeenCalledWith(ID, 4);
    expect(result.stdout).toBe("Created v4 and published it.\n");
  });

  it("needs --version <n> or --new, not both, and a label only with --new (exit 2, no call)", async () => {
    const cases: Array<[string[], string]> = [
      [[], PUSH_TARGET_MESSAGE],
      [["--version", "4", "--new"], PUSH_BOTH_TARGETS_MESSAGE],
      [["--version", "4", "--label", "x"], LABEL_NEEDS_NEW_MESSAGE],
      [["--new", "--label", "a", "--description", "b"], LABEL_AND_DESCRIPTION_MESSAGE],
    ];
    for (const [flags, message] of cases) {
      const refused = await cli(["config", "push", ID, "-f", file, ...flags]);
      expect(refused.code).toBe(2);
      expect(refused.stderr).toBe(`error: ${message}\n`);
    }
    expect(fake.clients).toHaveLength(0);
  });

  it("takes --description as --label's alias, and sends no label without one", async () => {
    fake.api.configurations.createVersion.mockResolvedValue(stored(4, "draft"));
    await cli(["config", "push", ID, "-f", file, "--new", "--description", "old name"]);
    expect(fake.api.configurations.createVersion).toHaveBeenLastCalledWith(ID, { yaml: YAML, label: "old name" });
    const json = await cli(["--json", "config", "push", ID, "-f", file, "--new"]);
    expect(fake.api.configurations.createVersion).toHaveBeenLastCalledWith(ID, { yaml: YAML });
    expect(JSON.parse(json.stdout)).toEqual({ action: "appended", versionNumber: 4, published: false });
  });

  it("prints a 422 configuration_invalid's errors and exits 4, nothing published; as JSON with --json", async () => {
    const errors = [
      { message: "unknown receiver", componentPath: "receivers::nope" },
      { message: "no pipelines", componentPath: null },
    ];
    fake.api.configurations.updateVersion.mockRejectedValue(refusal(422, "configuration_invalid", "The configuration isn't valid.", { errors }));
    const result = await cli(["config", "push", ID, "-f", file, "--version", "4", "--publish"]);
    expect(result.code).toBe(4);
    expect(fake.api.configurations.publishVersion).not.toHaveBeenCalled();
    expect(result.stdout).toBe("Invalid:\n  - unknown receiver (receivers::nope)\n  - no pipelines\n");
    expect(result.stderr).toBe(`error: ${PUSH_INVALID_MESSAGE}\n`);
    const json = await cli(["--json", "config", "push", ID, "-f", file, "--version", "4"]);
    expect(JSON.parse(json.stdout)).toEqual({ status: "invalid", errors });
    expect(JSON.parse(json.stderr)).toEqual({ error: { code: "check_failed", message: PUSH_INVALID_MESSAGE, status: null } });
  });

  it("says the version was saved but not published when the publish is refused (exit 1, its code and status kept)", async () => {
    fake.api.configurations.updateVersion.mockResolvedValue(stored(4, "draft"));
    fake.api.configurations.publishVersion.mockRejectedValue(refusal(503, "opamp_server_unavailable", "The fleet service is unavailable right now."));
    const result = await cli(["--json", "config", "push", ID, "-f", file, "--version", "4", "--publish"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: "opamp_server_unavailable",
        message: SAVED_NOT_PUBLISHED_MESSAGE(4, "The fleet service is unavailable right now."),
        status: 503,
      },
    });
    expect(SAVED_NOT_PUBLISHED_MESSAGE(4, "m")).toBe("Saved v4, but couldn't publish it: m");
  });

  it("keeps a publish's 401 and 403 as exit 3 with their words, and a timeout's code, the version saved", async () => {
    fake.api.configurations.updateVersion.mockResolvedValue(stored(4, "draft"));
    const answers: Array<[number, string, string, string]> = [
      [401, "invalid_api_token", "Missing or invalid API token", "Run telflo login."],
      [403, "insufficient_access", "This token can't do that.", READ_ONLY_TOKEN_MESSAGE],
    ];
    for (const [status, code, words, expected] of answers) {
      fake.api.configurations.publishVersion.mockRejectedValue(refusal(status, code, words));
      const result = await cli(["config", "push", ID, "-f", file, "--version", "4", "--publish"]);
      expect(result.code).toBe(3);
      expect(result.stderr.startsWith("error: Saved v4, but couldn't publish it: ")).toBe(true);
      expect(result.stderr.includes(expected)).toBe(true);
      const json = JSON.parse((await cli(["--json", "config", "push", ID, "-f", file, "--version", "4", "--publish"])).stderr) as {
        error: { code: string; status: number };
      };
      expect(json.error).toMatchObject({ code, status });
    }
    fake.api.configurations.publishVersion.mockRejectedValue(new TelfloTransportError("timeout", "The server didn't answer within 30 s."));
    const timedOut = JSON.parse((await cli(["--json", "config", "push", ID, "-f", file, "--version", "4", "--publish"])).stderr) as {
      error: { code: string; message: string };
    };
    expect(timedOut.error).toEqual({ code: "timeout", message: "Saved v4, but couldn't publish it: The server didn't answer within 30 s.", status: null });
  });

  it("keeps a 401 on the push itself as exit 3 with Run telflo login.", async () => {
    fake.api.configurations.updateVersion.mockRejectedValue(refusal(401, "invalid_api_token", "Missing or invalid API token"));
    const result = await cli(["config", "push", ID, "-f", file, "--version", "4"]);
    expect(result.code).toBe(3);
    expect(result.stderr).toBe("error: Missing or invalid API token. Run telflo login.\n");
  });

  it("says to run it again after a 409 (another save first), exit 1", async () => {
    fake.api.configurations.updateVersion.mockRejectedValue(refusal(409, "configuration_version_changed", "Changed."));
    const result = await cli(["--json", "config", "push", ID, "-f", file, "--version", "4"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr)).toEqual({ error: { code: "configuration_version_changed", message: PUSH_CHANGED_MESSAGE, status: 409 } });
  });

  it("says to push --new, not again, when the version named is published (409), exit 1", async () => {
    fake.api.configurations.updateVersion.mockRejectedValue(refusal(409, "configuration_version_published", "This version is published and can't be changed."));
    const json = await cli(["--json", "config", "push", ID, "-f", file, "--version", "4"]);
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stderr)).toEqual({ error: { code: "configuration_version_published", message: PUSH_PUBLISHED_MESSAGE(4), status: 409 } });
    const text = await cli(["config", "push", ID, "-f", file, "--version", "4"]);
    expect(text.stderr).toBe("error: Version 4 is published and can't change: nothing was saved. Push it with --new to save it as the next version.\n");
  });

  it("says nothing was saved when the validator couldn't check the text (503, exit 1); other refusals keep their words", async () => {
    fake.api.configurations.createVersion.mockRejectedValue(refusal(503, "validation_unavailable", "Validation is unavailable right now."));
    const unavailable = await cli(["config", "push", ID, "-f", file, "--new"]);
    expect(unavailable.code).toBe(1);
    expect(unavailable.stderr).toBe("error: Couldn't validate the configuration, so nothing was saved: Validation is unavailable right now.\n");
    fake.api.configurations.updateVersion.mockRejectedValue(refusal(400, "collector_version_retired", "That version is retired."));
    const retired = await cli(["config", "push", ID, "-f", file, "--version", "4"]);
    expect(retired.code).toBe(1);
    expect(retired.stderr).toBe("error: That version is retired.\n");
    fake.api.configurations.updateVersion.mockRejectedValue(refusal(409, "something_else", "Something else."));
    expect((await cli(["config", "push", ID, "-f", file, "--version", "4"])).stderr).toBe("error: Something else.\n");
    // A refusal that wasn't the envelope: the client's words for its status.
    fake.api.configurations.updateVersion.mockRejectedValue(refusal(503, null, "Unexpected reply (HTTP 503)."));
    const html = await cli(["config", "push", ID, "-f", file, "--version", "4"]);
    expect(html.code).toBe(1);
    expect(html.stderr).toBe("error: Couldn't validate the configuration, so nothing was saved: Unexpected reply (HTTP 503).\n");
  });
});
