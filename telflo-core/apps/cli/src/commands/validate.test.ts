import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refusal, useFakeApi } from "../../tests/fake-api.js";
import { runCli, type CliRun } from "../../tests/run-cli.js";
import { deleteCredentials, saveCredentials, type TokenKind } from "../credentials.js";
import { NO_SERVER_MESSAGE } from "../server.js";
import { CONFIG_NEEDS_LOGIN_MESSAGE, SIGN_IN_TO_VALIDATE_MESSAGE, VALIDATION_FAILED_MESSAGE } from "./validate.js";

/*
 * telflo validate against a fake TelfloApi: logged in, validate; logged
 * out, validateAnonymous (no token, no organization); --config's pin,
 * and the exit codes (0, 4, 2 for a 400 about the request, 1 for a 503).
 * Tokens are made at run time and checked with boolean canaries only.
 */

const SERVER = "https://telflo.example";
const ORGANIZATION = "0b7e8a9c-1d2e-4f30-8a4b-5c6d7e8f9a0b";
const ID = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";
const YAML = "receivers:\n  otlp: {}\n";
const VALID = { valid: true, collectorVersion: "0.147.0", errors: [] };

let token: string;

/** Runs the CLI; its output is checked for the token (a boolean) before any test reads it. */
async function cli(...args: Parameters<typeof runCli>): Promise<CliRun> {
  const result = await runCli(...args);
  expect(result.stdout.includes(token) || result.stderr.includes(token)).toBe(false);
  return result;
}
const fake = useFakeApi();
let file: string;

/** How many calls the fake API was asked, all operations together. */
function callCount(): number {
  return Object.values(fake.api).reduce((sum, resource) => sum + Object.values(resource).reduce((each, method) => each + method.mock.calls.length, 0), 0);
}

function store(kind: TokenKind = "service_account"): void {
  saveCredentials({ version: 1, server: SERVER, token, kind, tokenName: "ci", organizationId: ORGANIZATION });
}

/** The pin collectorOf reads: the versions list's first item (the latest). */
function pinIs(distribution: string, collectorVersion: string): void {
  fake.api.configurations.listVersions.mockResolvedValue({
    items: [
      {
        id: "00000000-0000-4000-8000-000000000002",
        versionNumber: 2,
        status: "published",
        label: null,
        distribution,
        collectorVersion,
        createdAt: "2026-10-26T12:00:00.000Z",
        publishedAt: "2026-10-26T12:00:00.000Z",
      },
    ],
    nextCursor: null,
  });
}

beforeEach(() => {
  token = `tf_${randomBytes(32).toString("base64url")}`;
  deleteCredentials();
  file = join(process.env.HOME!, `validate-${randomBytes(4).toString("hex")}.yaml`);
  writeFileSync(file, YAML);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("telflo validate, logged in", () => {
  it("sends the file's YAML with the token and says it's valid", async () => {
    store();
    fake.api.validation.validate.mockResolvedValue(VALID);
    const result = await cli(["validate", file]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("Valid (collector 0.147.0).\n");
    expect(callCount()).toBe(1);
    expect(fake.clients[0]?.baseUrl).toBe(SERVER);
    expect(fake.clients[0]?.token === token).toBe(true);
    expect(fake.api.validation.validate).toHaveBeenCalledWith({ yaml: YAML });
  });

  it("sends --distribution and --collector-version, and the organization for a person's token", async () => {
    store("person");
    fake.api.validation.validate.mockResolvedValue(VALID);
    await cli(["validate", "-", "--distribution", "otelcol-k8s", "--collector-version", "0.146.0"], { input: YAML });
    expect(fake.api.validation.validate).toHaveBeenCalledWith({ yaml: YAML, distribution: "otelcol-k8s", collectorVersion: "0.146.0" });
    expect(await (fake.clients[0]?.organizationId as () => Promise<string | undefined>)()).toBe(ORGANIZATION);
  });

  it("prints the collector's errors and exits 4 when the text is invalid; --json prints the verdict", async () => {
    store();
    const invalid = {
      valid: false,
      collectorVersion: "0.147.0",
      errors: [
        { message: "unknown receiver", componentPath: "receivers::nope" },
        { message: "no pipelines", componentPath: null },
      ],
    };
    fake.api.validation.validate.mockResolvedValue(invalid);
    const result = await cli(["validate", file]);
    expect(result.code).toBe(4);
    expect(result.stdout).toBe("Invalid (collector 0.147.0):\n  - unknown receiver (receivers::nope)\n  - no pipelines\n");
    expect(result.stderr).toBe(`error: ${VALIDATION_FAILED_MESSAGE}\n`);
    const json = await cli(["--json", "validate", file]);
    expect(json.code).toBe(4);
    expect(JSON.parse(json.stdout)).toEqual(invalid);
  });

  it("validates on a stored configuration's pin with --config (collectorOf), an explicit flag still winning", async () => {
    store();
    pinIs("otelcol-k8s", "0.140.0");
    fake.api.validation.validate.mockResolvedValue(VALID);
    const result = await cli(["validate", file, "--config", ID.toUpperCase()]);
    expect(result.code).toBe(0);
    expect(fake.api.configurations.listVersions).toHaveBeenCalledWith(ID);
    expect(fake.api.validation.validate).toHaveBeenLastCalledWith({ yaml: YAML, distribution: "otelcol-k8s", collectorVersion: "0.140.0" });
    expect(result.stderr).toBe(`# validating on otelcol-k8s 0.140.0 (from configuration ${ID})\n`);
    const json = await cli(["--json", "validate", file, "--config", ID, "--collector-version", "0.147.0"]);
    expect(fake.api.validation.validate).toHaveBeenLastCalledWith({ yaml: YAML, distribution: "otelcol-k8s", collectorVersion: "0.147.0" });
    expect(json.stderr).toBe("");
  });

  it("is exit 2 for a 400 about the request (an unknown or retired version, a distribution), exit 1 for any other", async () => {
    store();
    for (const code of ["collector_version_unknown", "collector_version_retired", "collector_distribution_unknown", "invalid_request"]) {
      fake.api.validation.validate.mockRejectedValue(refusal(400, code, "The catalogue has no such version."));
      const result = await cli(["--json", "validate", file]);
      expect(result.code).toBe(2);
      expect(JSON.parse(result.stderr)).toEqual({ error: { code, message: "The catalogue has no such version.", status: 400 } });
    }
    fake.api.validation.validate.mockRejectedValue(refusal(400, "organization_required", "Name the organization."));
    expect((await cli(["validate", file])).code).toBe(1);
    fake.api.validation.validate.mockRejectedValue(refusal(400, null, "Unexpected reply (HTTP 400)."));
    const html = await cli(["validate", file]);
    expect(html.code).toBe(1);
    expect(html.stderr).toBe("error: Unexpected reply (HTTP 400).\n");
  });

  it("keeps a logged-in 404 as the API's refusal, never the anonymous route's sign-in words", async () => {
    store();
    fake.api.validation.validate.mockRejectedValue(refusal(404, "not_found", "No route for POST /api/public/v1/validate"));
    const result = await cli(["--json", "validate", file]);
    expect(result.code).not.toBe(3);
    expect(result.stderr.includes(SIGN_IN_TO_VALIDATE_MESSAGE)).toBe(false);
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: "not_found", status: 404 } });
  });

  it("keeps a 401 as exit 3 with Run telflo login.", async () => {
    store();
    fake.api.validation.validate.mockRejectedValue(refusal(401, "invalid_api_token", "Missing or invalid API token"));
    const result = await cli(["validate", file]);
    expect(result.code).toBe(3);
    expect(result.stderr).toBe("error: Missing or invalid API token. Run telflo login.\n");
  });

  it("is exit 1 when the validator couldn't check the text (503): not a verdict", async () => {
    store();
    fake.api.validation.validate.mockRejectedValue(refusal(503, "validation_unavailable", "Validation is unavailable right now."));
    const result = await cli(["validate", file]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("error: Couldn't validate (not a verdict on the YAML): Validation is unavailable right now.\n");
    fake.api.validation.validate.mockRejectedValue(refusal(503, null, "Unexpected reply (HTTP 503)."));
    const html = await cli(["--json", "validate", file]);
    expect(html.code).toBe(1);
    expect(JSON.parse(html.stderr)).toEqual({
      error: { code: "api_error", message: "Couldn't validate (not a verdict on the YAML): Unexpected reply (HTTP 503).", status: 503 },
    });
  });

  it("uses TELFLO_TOKEN with TELFLO_SERVER", async () => {
    vi.stubEnv("TELFLO_TOKEN", token);
    vi.stubEnv("TELFLO_SERVER", "https://other.example");
    fake.api.validation.validate.mockResolvedValue(VALID);
    expect((await cli(["validate", file])).code).toBe(0);
    expect(fake.clients[0]?.baseUrl).toBe("https://other.example");
    expect(fake.clients[0]?.token === token).toBe(true);
  });
});

describe("server strings in human lines", () => {
  it("strips control characters from the verdict's version and errors, and from --config's pin", async () => {
    store();
    const ESCAPE = "\u001b[2J\u0007";
    pinIs(`d${ESCAPE}`, "0.1.0");
    fake.api.validation.validate.mockResolvedValue({ valid: false, collectorVersion: `0.1.0${ESCAPE}`, errors: [{ message: `m${ESCAPE}`, componentPath: null }] });
    const result = await cli(["validate", file, "--config", ID]);
    expect(result.stdout).toBe("Invalid (collector 0.1.0[2J):\n  - m[2J\n");
    expect(result.stderr.startsWith("# validating on d[2J 0.1.0 (")).toBe(true);
    fake.api.validation.validate.mockResolvedValue({ valid: true, collectorVersion: `0.1.0${ESCAPE}`, errors: [] });
    expect((await cli(["validate", file])).stdout).toBe("Valid (collector 0.1.0[2J).\n");
  });
});

describe("telflo validate, not logged in (the anonymous route)", () => {
  it("calls validateAnonymous on TELFLO_SERVER, with no token and no organization", async () => {
    vi.stubEnv("TELFLO_SERVER", "https://telflo.example.com");
    fake.api.validation.validateAnonymous.mockResolvedValue(VALID);
    const result = await cli(["validate", file, "--distribution", "otelcol-contrib"]);
    expect(result.code).toBe(0);
    expect(callCount()).toBe(1);
    expect(fake.clients[0]?.baseUrl).toBe("https://telflo.example.com");
    expect(fake.clients[0]?.token).toBeUndefined();
    expect(fake.clients[0]?.organizationId).toBeUndefined();
    expect(fake.api.validation.validateAnonymous).toHaveBeenCalledWith({ yaml: YAML, distribution: "otelcol-contrib" });
  });

  it("has no default server: without TELFLO_SERVER it is exit 2, naming --server and TELFLO_SERVER, before any call", async () => {
    const result = await cli(["validate", file]);
    expect(result.code).toBe(2);
    expect(result.stderr).toBe(`error: ${NO_SERVER_MESSAGE}\n`);
    expect(fake.clients).toHaveLength(0);
  });

  it("goes to TELFLO_SERVER, and keeps the exit codes", async () => {
    vi.stubEnv("TELFLO_SERVER", "http://127.0.0.1:4100");
    fake.api.validation.validateAnonymous.mockResolvedValue({ valid: false, collectorVersion: "0.147.0", errors: [] });
    const result = await cli(["validate", file]);
    expect(result.code).toBe(4);
    expect(fake.clients[0]?.baseUrl).toBe("http://127.0.0.1:4100");
  });

  it("refuses --config without a login (exit 3), before any call; a usage error first is exit 2", async () => {
    const result = await cli(["validate", file, "--config", ID]);
    expect(result.code).toBe(3);
    expect(result.stderr).toBe(`error: ${CONFIG_NEEDS_LOGIN_MESSAGE}\n`);
    expect((await cli(["validate", join(process.env.HOME!, "missing.yaml"), "--config", ID])).code).toBe(2);
    expect((await cli(["validate", file, "--config", "prod"])).code).toBe(2);
    expect(fake.clients).toHaveLength(0);
  });

  it("refuses a file it can't read (exit 2)", async () => {
    expect((await cli(["validate", join(process.env.HOME!, "missing.yaml")])).code).toBe(2);
    expect(fake.clients).toHaveLength(0);
  });

  it("says to log in (exit 3) when the server doesn't validate without one: its anonymous route answers 404", async () => {
    vi.stubEnv("TELFLO_SERVER", "https://telflo.example.com");
    fake.api.validation.validateAnonymous.mockRejectedValue(refusal(404, "not_found", "No route for POST /api/public/v1/validate/anonymous"));
    const result = await cli(["validate", file]);
    expect(result.code).toBe(3);
    expect(result.stderr).toBe(`error: ${SIGN_IN_TO_VALIDATE_MESSAGE}\n`);
    expect(result.stdout).toBe("");

    const json = await cli(["--json", "validate", file]);
    expect(json.code).toBe(3);
    expect(JSON.parse(json.stderr)).toEqual({ error: { code: "login_required", message: SIGN_IN_TO_VALIDATE_MESSAGE, status: 404 } });
    // Fixed words: nothing of the server's reply.
    expect(json.stderr.includes("No route for")).toBe(false);
  });
});
