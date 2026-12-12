/*
 * The server's release, as the public API names it to an accepted token
 * (`Telflo-Version`: a release such as 0.2.8, or `dev` for a development
 * build), and the oldest release the client changes anything through. A
 * server before 0.2.8 sends no header; one of them may save a version
 * without validating it, which this client's workflows assume the server
 * did, so a change against it is refused before it is sent.
 */

/** The reply header naming the server's release. */
export const TELFLO_VERSION_HEADER = "telflo-version";
/** The oldest release this client sends a change to. */
export const MINIMUM_SERVER_VERSION = "0.2.8";
/** A development build's `Telflo-Version`. */
export const DEVELOPMENT_SERVER_VERSION = "dev";

const RELEASE_VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;

export const SERVER_TOO_OLD_MESSAGE = (origin: string, serverVersion: string | null): string =>
  `${origin} runs ${serverVersion === null ? "a Telflo release older than" : `Telflo ${serverVersion}, older than`} ${MINIMUM_SERVER_VERSION}, ` +
  `which this client needs to make changes: nothing was changed. Upgrade the server, or use the CLI or MCP server released with it.`;

/**
 * A change refused before it was sent: the server is older than
 * MINIMUM_SERVER_VERSION. `serverVersion` is the release it named, or null
 * when it named none (before 0.2.8) or one this client can't read.
 */
export class TelfloServerVersionError extends Error {
  constructor(
    readonly serverVersion: string | null,
    message: string,
  ) {
    super(message);
    this.name = "TelfloServerVersionError";
  }
}

function releaseParts(version: string): number[] | undefined {
  const match = RELEASE_VERSION.exec(version);
  return match === null ? undefined : match.slice(1).map(Number);
}

/** The release a `Telflo-Version` names, or null when it names none this client reads (no header, or not a release or `dev`). */
export function serverVersionOf(header: string | null): string | null {
  if (header === null) return null;
  const value = header.trim();
  return value === DEVELOPMENT_SERVER_VERSION || releaseParts(value) !== undefined ? value : null;
}

/** Whether a change may be sent to a server of this release: `dev`, or a release at least MINIMUM_SERVER_VERSION. */
export function isSupportedServerVersion(serverVersion: string | null): boolean {
  if (serverVersion === null) return false;
  if (serverVersion === DEVELOPMENT_SERVER_VERSION) return true;
  const given = releaseParts(serverVersion);
  const minimum = releaseParts(MINIMUM_SERVER_VERSION)!;
  if (given === undefined) return false;
  for (let index = 0; index < minimum.length; index += 1) {
    if (given[index]! !== minimum[index]!) return given[index]! > minimum[index]!;
  }
  return true;
}
