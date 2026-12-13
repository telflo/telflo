import { describe, expect, it } from "vitest";
import { call, connect, fakeApi, readySession, refusal } from "../../tests/support.js";
import { PUSH_CHANGED_MESSAGE, PUSH_PUBLISHED_MESSAGE } from "./configurations.js";

/* The configuration tools against a fake TelfloApi, the client's workflows over it. */

const ID = "1c8f9bad-2e3f-4a41-9b5c-6d7e8f9a0b1c";
const YAML = "receivers:\n  otlp: {}\n";
const AT = "2026-10-26T12:00:00.000Z";

const configuration = { id: ID, name: "prod", description: "", organizationId: "o", updatedAt: AT, latestVersionNumber: 3, latestPublishedVersionNumber: 2 };
const version = (versionNumber: number, status: "draft" | "published") => ({
  id: `00000000-0000-4000-8000-00000000000${versionNumber}`,
  versionNumber,
  status,
  label: null,
  distribution: "otelcol-contrib",
  collectorVersion: "0.147.0",
  createdAt: AT,
  publishedAt: status === "published" ? AT : null,
});
const stored = (versionNumber: number, status: "draft" | "published") => ({ ...version(versionNumber, status), configurationId: ID, yaml: YAML });

describe("reading configurations", () => {
  it("lists every configuration, and reads one with its versions", async () => {
    const api = fakeApi();
    api.configurations.listAll.mockResolvedValue([configuration] as never);
    api.configurations.get.mockResolvedValue(configuration as never);
    api.configurations.listVersions.mockResolvedValue({ items: [version(3, "draft"), version(2, "published")], nextCursor: null } as never);
    const client = await connect(readySession(api));
    expect((await call(client, "list_configurations")).structured).toEqual({ items: [configuration] });
    expect((await call(client, "get_configuration", { configuration_id: ID })).structured).toEqual({
      configuration,
      versions: [version(3, "draft"), version(2, "published")],
    });
  });

  it("reads a version's YAML (the latest when none is named, chosen saying so) and its saved rules", async () => {
    const api = fakeApi();
    api.configurations.get.mockResolvedValue(configuration as never);
    api.configurations.getVersion.mockResolvedValue(stored(3, "draft") as never);
    api.validationPipelines.list.mockResolvedValue({ items: [{ pipeline: "logs/in", rules: [] }], nextCursor: null } as never);
    const client = await connect(readySession(api));
    expect((await call(client, "get_configuration_version", { configuration_id: ID })).structured).toEqual({ version: stored(3, "draft"), versionNumber: 3, chosen: "latest" });
    expect(api.configurations.getVersion).toHaveBeenCalledWith(ID, 3);
    expect((await call(client, "get_validation_rules", { configuration_id: ID, version: 2 })).structured).toEqual({
      versionNumber: 2,
      chosen: "given",
      items: [{ pipeline: "logs/in", rules: [] }],
    });
  });
});

describe("writing configurations", () => {
  it("creates one from a YAML", async () => {
    const api = fakeApi();
    api.configurations.create.mockResolvedValue({ ...configuration, latestVersionNumber: 1, latestPublishedVersionNumber: null } as never);
    const answer = await call(await connect(readySession(api)), "create_configuration", { name: "prod", yaml: YAML });
    expect(api.configurations.create).toHaveBeenCalledWith({ name: "prod", yaml: YAML });
    expect(answer.structured).toMatchObject({ id: ID, latestVersionNumber: 1 });
  });

  it("pushes to a draft's number (a validated PATCH) or as \"new\" with a label, and publishes with publish", async () => {
    const api = fakeApi();
    api.configurations.updateVersion.mockResolvedValue(stored(4, "draft") as never);
    api.configurations.createVersion.mockResolvedValue(stored(5, "draft") as never);
    api.configurations.publishVersion.mockResolvedValue(stored(5, "published") as never);
    const client = await connect(readySession(api));
    expect((await call(client, "push_configuration_version", { configuration_id: ID, yaml: YAML, target: 4 })).structured).toEqual({
      status: "saved",
      action: "patched",
      versionNumber: 4,
      published: false,
    });
    expect(api.configurations.updateVersion).toHaveBeenCalledWith(ID, 4, { yaml: YAML }, { validate: true });
    const appended = await call(client, "push_configuration_version", { configuration_id: ID, yaml: YAML, target: "new", label: "tighter", publish: true });
    expect(appended.structured).toEqual({ status: "saved", action: "appended", versionNumber: 5, published: true });
    expect(api.configurations.createVersion).toHaveBeenCalledWith(ID, { yaml: YAML, label: "tighter" });
  });

  it("answers an invalid YAML as a result, nothing saved; a label with a number, and a 409, as tool errors", async () => {
    const api = fakeApi();
    const errors = [{ message: "unknown receiver", componentPath: "receivers::nope" }];
    api.configurations.updateVersion.mockRejectedValue(refusal(422, "configuration_invalid", "The configuration isn't valid.", { errors }));
    const client = await connect(readySession(api));
    const invalid = await call(client, "push_configuration_version", { configuration_id: ID, yaml: YAML, target: 4, publish: true });
    expect(invalid).toMatchObject({ isError: false, structured: { status: "invalid", errors } });
    expect(api.configurations.publishVersion).not.toHaveBeenCalled();
    expect(await call(client, "push_configuration_version", { configuration_id: ID, yaml: YAML, target: 4, label: "x" })).toMatchObject({
      isError: true,
      structured: { error: { code: "invalid_argument" } },
    });
    api.configurations.updateVersion.mockRejectedValue(refusal(409, "configuration_version_changed", "Changed."));
    expect(await call(client, "push_configuration_version", { configuration_id: ID, yaml: YAML, target: 4 })).toMatchObject({
      isError: true,
      structured: { error: { message: PUSH_CHANGED_MESSAGE, code: "configuration_version_changed", status: 409 } },
    });
    api.configurations.updateVersion.mockRejectedValue(refusal(409, "configuration_version_published", "This version is published and can't be changed."));
    expect(await call(client, "push_configuration_version", { configuration_id: ID, yaml: YAML, target: 4 })).toMatchObject({
      isError: true,
      structured: { error: { message: PUSH_PUBLISHED_MESSAGE(4), code: "configuration_version_published", status: 409 } },
    });
  });

  it("publishes a version; a refused save-then-publish says the version was saved", async () => {
    const api = fakeApi();
    api.configurations.publishVersion.mockResolvedValue(stored(3, "published") as never);
    const client = await connect(readySession(api));
    expect((await call(client, "publish_configuration_version", { configuration_id: ID, version: 3 })).structured).toMatchObject({ versionNumber: 3, status: "published" });
    api.configurations.updateVersion.mockResolvedValue(stored(4, "draft") as never);
    api.configurations.publishVersion.mockRejectedValue(refusal(503, "opamp_server_unavailable", "Unavailable."));
    expect(await call(client, "push_configuration_version", { configuration_id: ID, yaml: YAML, target: 4, publish: true })).toMatchObject({
      isError: true,
      structured: { error: { message: "Saved v4, but couldn't publish it: Unavailable.", status: 503 } },
    });
  });
});
