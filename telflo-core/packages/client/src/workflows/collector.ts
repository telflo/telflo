import { TelfloTransportError, UNEXPECTED_REPLY_MESSAGE } from "../api/errors.js";
import type { TelfloApi } from "../api/telflo-api.js";
import type { VersionChoice } from "./configurations.js";
import { NoSuchVersion } from "./errors.js";

/*
 * The collector a configuration's version is pinned to, so a local file is
 * validated or tested on exactly what the configuration runs (`validate
 * --config`, `test --config`). One call either way (row 4.3): the versions
 * list, highest first, each item carrying its distribution and collector
 * version. Its words for people (`describePin`) are the tools' (4.6).
 */

export interface CollectorOfInput {
  configurationId: string;
  /** Left out, the latest. */
  version?: number | undefined;
}

export interface CollectorPin {
  distribution: string;
  collectorVersion: string;
  /** The version the pin is that of. */
  versionNumber: number;
  chosen: VersionChoice;
}

/**
 * The pin of the version given, or of the latest (the list's first item).
 * A number the configuration hasn't is NoSuchVersion; a configuration the
 * caller can't see is the API's 404.
 */
export async function collectorOf(api: Pick<TelfloApi, "configurations">, input: CollectorOfInput): Promise<CollectorPin> {
  const { configurationId, version } = input;
  const { items } = await api.configurations.listVersions(configurationId);
  const found = version === undefined ? items[0] : items.find((item) => item.versionNumber === version);
  if (found === undefined) {
    if (version !== undefined) throw new NoSuchVersion(configurationId, version);
    // Every configuration the API shows has its version 1: an empty list isn't one it answers.
    throw new TelfloTransportError("invalid_reply", UNEXPECTED_REPLY_MESSAGE(200), 200);
  }
  return {
    distribution: found.distribution,
    collectorVersion: found.collectorVersion,
    versionNumber: found.versionNumber,
    chosen: version === undefined ? "latest" : "given",
  };
}
