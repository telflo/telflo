import { describe, expect, it, vi } from "vitest";
import { TelfloApiError, TelfloTransportError } from "../api/errors.js";
import type { TelfloApi } from "../api/telflo-api.js";
import { NoSuchVersion } from "./errors.js";
import { createWorkflows } from "./workflows.js";

/*
 * collectorOf over a mock TelfloApi: the phase 4 table's rows, tagged.
 */

const CONFIGURATION_ID = "1d6f1c7e-2b9a-4a35-9c55-0e3f6f8f2a11";

const summary = (versionNumber: number, collectorVersion: string, distribution = "otelcol-contrib") => ({
  id: `version-${versionNumber}`,
  versionNumber,
  status: "draft" as const,
  label: null,
  distribution,
  collectorVersion,
  createdAt: "2026-12-05T00:00:00.000Z",
  publishedAt: null,
});

/** Only the versions list: any other call is absent, so a stray one fails. */
function mockApi(items = [summary(3, "0.130.0", "clickstack"), summary(2, "0.120.0", "clickstack"), summary(1, "0.110.0")]) {
  const configurations = { listVersions: vi.fn().mockResolvedValue({ items, nextCursor: null }) };
  const api = { configurations } as unknown as TelfloApi;
  return { configurations, workflows: createWorkflows({ api }) };
}

describe("collectorOf", () => {
  it("[4.2] [4.3] the latest's pin is the versions list's first item, in one call", async () => {
    const { workflows, configurations } = mockApi();
    expect(await workflows.collectorOf({ configurationId: CONFIGURATION_ID })).toEqual({
      distribution: "clickstack",
      collectorVersion: "0.130.0",
      versionNumber: 3,
      chosen: "latest",
    });
    expect(configurations.listVersions).toHaveBeenCalledTimes(1);
    expect(configurations.listVersions).toHaveBeenCalledWith(CONFIGURATION_ID);
  });

  it("[4.2] [4.3] a number's pin is its item in the same list, in one call", async () => {
    const { workflows, configurations } = mockApi();
    expect(await workflows.collectorOf({ configurationId: CONFIGURATION_ID, version: 1 })).toEqual({
      distribution: "otelcol-contrib",
      collectorVersion: "0.110.0",
      versionNumber: 1,
      chosen: "given",
    });
    expect(configurations.listVersions).toHaveBeenCalledTimes(1);
  });

  it("[4.4] a number the configuration hasn't is NoSuchVersion, in the old CLI's words", async () => {
    const { workflows } = mockApi();
    const failure = await workflows.collectorOf({ configurationId: CONFIGURATION_ID, version: 9 }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NoSuchVersion);
    expect(failure).toMatchObject({
      configurationId: CONFIGURATION_ID,
      versionNumber: 9,
      message: `Configuration ${CONFIGURATION_ID} has no version 9.`,
    });
  });

  it("[4.5] a configuration the caller can't see is the API's 404, passed through", async () => {
    const { workflows, configurations } = mockApi();
    const notFound = new TelfloApiError(404, "configuration_not_found", "Configuration not found");
    configurations.listVersions.mockRejectedValueOnce(notFound);
    await expect(workflows.collectorOf({ configurationId: "not-a-uuid" })).rejects.toBe(notFound);
  });

  it("an empty list, which the API never answers, is an unexpected reply", async () => {
    const { workflows } = mockApi([]);
    const failure = await workflows.collectorOf({ configurationId: CONFIGURATION_ID }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(TelfloTransportError);
    expect(failure).toMatchObject({ kind: "invalid_reply", message: "Unexpected reply (HTTP 200)." });
  });
});
