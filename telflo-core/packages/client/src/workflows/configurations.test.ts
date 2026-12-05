import { describe, expect, it, vi } from "vitest";
import { TelfloApiError, TelfloArgumentError, TelfloTransportError } from "../api/errors.js";
import type { TelfloApi } from "../api/telflo-api.js";
import { LABEL_WITH_VERSION_MESSAGE } from "./configurations.js";
import { SavedNotPublished } from "./errors.js";
import { createWorkflows } from "./workflows.js";

/*
 * The configurations' workflows over a mock TelfloApi: which calls each
 * makes, in what order, and what it answers (the phase 3 client table's
 * rows, tagged).
 */

const CONFIGURATION_ID = "1d6f1c7e-2b9a-4a35-9c55-0e3f6f8f2a11";

const versionReply = (versionNumber: number, overrides: Record<string, unknown> = {}) => ({
  id: `version-${versionNumber}`,
  configurationId: CONFIGURATION_ID,
  versionNumber,
  status: "draft" as const,
  label: null,
  distribution: "otelcol-contrib",
  collectorVersion: "0.162.0",
  createdAt: "2026-12-05T00:00:00.000Z",
  publishedAt: null,
  yaml: `version: ${versionNumber}\n`,
  ...overrides,
});

const configurationReply = { id: CONFIGURATION_ID, latestVersionNumber: 4, latestPublishedVersionNumber: 2 };

/** The operations the workflows call, each a mock; anything else is absent, so a stray call fails. */
function mockApi() {
  const configurations = {
    get: vi.fn().mockResolvedValue(configurationReply),
    getVersion: vi.fn(async (_id: string, versionNumber: number) => versionReply(versionNumber)),
    updateVersion: vi.fn(async (_id: string, versionNumber: number) => versionReply(versionNumber)),
    createVersion: vi.fn(async () => versionReply(5)),
    publishVersion: vi.fn(async (_id: string, versionNumber: number) => versionReply(versionNumber, { status: "published" })),
  };
  const validationPipelines = { list: vi.fn().mockResolvedValue({ items: [{ pipeline: "logs/main", rules: [] }], nextCursor: null }) };
  const api = { configurations, validationPipelines } as unknown as TelfloApi;
  return { api, configurations, validationPipelines, workflows: createWorkflows({ api }) };
}

const invalid = (details: unknown) => new TelfloApiError(422, "configuration_invalid", "The configuration is not valid.", details);

describe("pullVersion", () => {
  it("[3.19] with a number reads that version only: one call", async () => {
    const { workflows, configurations } = mockApi();
    const pulled = await workflows.pullVersion({ configurationId: CONFIGURATION_ID, version: 2 });
    expect(configurations.get).not.toHaveBeenCalled();
    expect(configurations.getVersion).toHaveBeenCalledWith(CONFIGURATION_ID, 2);
    expect(pulled).toEqual({ version: versionReply(2), versionNumber: 2, chosen: "given" });
  });

  it("[3.19] [3.20] without one reads the configuration's latestVersionNumber, then that version, and names the choice", async () => {
    const { workflows, configurations } = mockApi();
    const pulled = await workflows.pullVersion({ configurationId: CONFIGURATION_ID });
    expect(configurations.get).toHaveBeenCalledWith(CONFIGURATION_ID);
    expect(configurations.getVersion).toHaveBeenCalledWith(CONFIGURATION_ID, 4);
    expect(pulled).toEqual({ version: versionReply(4), versionNumber: 4, chosen: "latest" });
  });

  it("[3.33] [3.34] a number the configuration hasn't is the API's 404, passed through; numbers aren't checked first", async () => {
    const { workflows, configurations } = mockApi();
    const notFound = new TelfloApiError(404, "configuration_version_not_found", "Version not found");
    configurations.getVersion.mockRejectedValueOnce(notFound);
    await expect(workflows.pullVersion({ configurationId: CONFIGURATION_ID, version: 99 })).rejects.toBe(notFound);
    await workflows.pullVersion({ configurationId: CONFIGURATION_ID, version: 0 });
    expect(configurations.getVersion).toHaveBeenLastCalledWith(CONFIGURATION_ID, 0);
  });
});

describe("pushVersion", () => {
  it("[3.25] [3.31] a version's number PATCHes that draft with ?validate=true: patched", async () => {
    const { workflows, configurations } = mockApi();
    const result = await workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "a: 1\n", target: { version: 3 } });
    expect(configurations.updateVersion).toHaveBeenCalledWith(CONFIGURATION_ID, 3, { yaml: "a: 1\n" }, { validate: true });
    expect(configurations.createVersion).not.toHaveBeenCalled();
    expect(configurations.publishVersion).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "saved", action: "patched", versionNumber: 3, published: false });
  });

  it("[3.25] [3.27] \"new\" appends the next version, the API validating it, with its label: appended", async () => {
    const { workflows, configurations } = mockApi();
    const result = await workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "a: 1\n", target: "new", label: "Fifth" });
    expect(configurations.createVersion).toHaveBeenCalledWith(CONFIGURATION_ID, { yaml: "a: 1\n", label: "Fifth" });
    expect(configurations.updateVersion).not.toHaveBeenCalled();
    expect(result).toEqual({ status: "saved", action: "appended", versionNumber: 5, published: false });
    await workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "b: 1\n", target: "new" });
    expect(configurations.createVersion).toHaveBeenLastCalledWith(CONFIGURATION_ID, { yaml: "b: 1\n" });
  });

  it("[3.27] a label with a number is refused before any call", async () => {
    const { workflows, configurations } = mockApi();
    const refused = workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "a: 1\n", target: { version: 3 }, label: "x" });
    await expect(refused).rejects.toBeInstanceOf(TelfloArgumentError);
    await expect(refused).rejects.toThrow(LABEL_WITH_VERSION_MESSAGE);
    expect(configurations.updateVersion).not.toHaveBeenCalled();
  });

  it("[3.28] an invalid text is a result with the collector's errors, read defensively; nothing published", async () => {
    const { workflows, configurations } = mockApi();
    const errors = [
      { message: "unknown receiver", componentPath: "receivers.nope" },
      { message: "no path", componentPath: 7 },
      { notAnError: true },
    ];
    for (const target of [{ version: 3 }, "new"] as const) {
      const call = target === "new" ? configurations.createVersion : configurations.updateVersion;
      call.mockRejectedValueOnce(invalid({ errors }));
      const result = await workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "bad", target, publish: true });
      expect(result).toEqual({
        status: "invalid",
        errors: [
          { message: "unknown receiver", componentPath: "receivers.nope" },
          { message: "no path", componentPath: null },
        ],
      });
    }
    configurations.updateVersion.mockRejectedValueOnce(invalid(undefined));
    expect(await workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "bad", target: { version: 3 } })).toEqual({ status: "invalid", errors: [] });
    expect(configurations.publishVersion).not.toHaveBeenCalled();
  });

  it("[3.29] a 409 or a 503 passes through as the API's TelfloApiError; a 422 of another code too", async () => {
    const { workflows, configurations } = mockApi();
    for (const error of [
      new TelfloApiError(409, "configuration_version_changed", "This version changed while it was being validated."),
      new TelfloApiError(409, "configuration_version_published", "This version is published and can't be changed."),
      new TelfloApiError(503, "validation_unavailable", "Validation is unavailable."),
      new TelfloApiError(422, "something_else", "Other."),
    ]) {
      configurations.updateVersion.mockRejectedValueOnce(error);
      await expect(workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "a", target: { version: 3 } })).rejects.toBe(error);
    }
  });

  it("[3.30] [3.31] with publish, publishes by the number the save's reply gave: published", async () => {
    const { workflows, configurations } = mockApi();
    configurations.createVersion.mockResolvedValueOnce(versionReply(7));
    const result = await workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "a", target: "new", publish: true });
    expect(configurations.publishVersion).toHaveBeenCalledWith(CONFIGURATION_ID, 7);
    expect(result).toEqual({ status: "saved", action: "appended", versionNumber: 7, published: true });
  });

  it("[3.30] a publish that fails after the save is SavedNotPublished with the saved number and the cause", async () => {
    const { workflows, configurations } = mockApi();
    for (const cause of [new TelfloApiError(503, "publishing_unavailable", "Publishing is unavailable."), new TelfloTransportError("timeout", "Timed out.")]) {
      configurations.publishVersion.mockRejectedValueOnce(cause);
      const failure = await workflows
        .pushVersion({ configurationId: CONFIGURATION_ID, yaml: "a", target: { version: 3 }, publish: true })
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(SavedNotPublished);
      expect(failure).toMatchObject({ versionNumber: 3, cause, message: "Saved v3, but couldn't publish it." });
    }
  });

  it("[3.18] sends no If-Match or validate flag of its own on the append: the API's default validates", async () => {
    const { workflows, configurations } = mockApi();
    await workflows.pushVersion({ configurationId: CONFIGURATION_ID, yaml: "a", target: "new" });
    expect(configurations.createVersion.mock.calls[0]).toHaveLength(2);
  });
});

describe("rulesOf", () => {
  it("[3.32] the version given: its validation pipelines, one call", async () => {
    const { workflows, configurations, validationPipelines } = mockApi();
    const rules = await workflows.rulesOf({ configurationId: CONFIGURATION_ID, version: 2 });
    expect(configurations.get).not.toHaveBeenCalled();
    expect(validationPipelines.list).toHaveBeenCalledWith(CONFIGURATION_ID, 2);
    expect(rules).toEqual({ versionNumber: 2, chosen: "given", items: [{ pipeline: "logs/main", rules: [] }] });
  });

  it("[3.32] without one: the latest's number as pullVersion chooses it, then its pipelines", async () => {
    const { workflows, validationPipelines } = mockApi();
    const rules = await workflows.rulesOf({ configurationId: CONFIGURATION_ID });
    expect(validationPipelines.list).toHaveBeenCalledWith(CONFIGURATION_ID, 4);
    expect(rules).toMatchObject({ versionNumber: 4, chosen: "latest" });
  });
});
