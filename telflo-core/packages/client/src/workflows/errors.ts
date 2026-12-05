/*
 * The workflows' own errors, beside the API layer's (TelfloApiError,
 * TelfloTransportError, TelfloArgumentError): each a step a workflow took
 * that a tool must word, never a reply's body or a configuration's text.
 */

/**
 * `pushVersion` saved the version but couldn't publish it: `versionNumber`
 * is the saved version, `cause` the publish's error (a TelfloApiError, a
 * TelfloTransportError). The tool says both: the save stands.
 */
export class SavedNotPublished extends Error {
  constructor(
    readonly versionNumber: number,
    override readonly cause: unknown,
  ) {
    super(`Saved v${versionNumber}, but couldn't publish it.`);
    this.name = "SavedNotPublished";
  }
}

/**
 * A version number the configuration hasn't (`collectorOf`, which looks the
 * number up in the versions list itself). Its words are the old CLI's.
 */
export class NoSuchVersion extends Error {
  constructor(
    readonly configurationId: string,
    readonly versionNumber: number,
  ) {
    super(`Configuration ${configurationId} has no version ${versionNumber}.`);
    this.name = "NoSuchVersion";
  }
}

/**
 * A configuration with no published version, where a workflow needed its
 * highest published one (`createGroup`, `assignVersion` without a version).
 * The words name no command: a tool adds its own hint.
 */
export class NothingPublished extends Error {
  constructor(readonly configurationId: string) {
    super(`Configuration ${configurationId} has no published version.`);
    this.name = "NothingPublished";
  }
}

/**
 * `assignVersion` without a group, when several of the fleet's groups serve
 * the configuration: their ids, to choose from. A group's name is
 * configuration text, never in the words.
 */
export class AmbiguousGroup extends Error {
  constructor(
    readonly fleetId: string,
    readonly groupIds: readonly string[],
  ) {
    super(`Several groups of fleet ${fleetId} serve this configuration: name one.`);
    this.name = "AmbiguousGroup";
  }
}

/**
 * `assignVersion` without a group, when none of the fleet's groups serves
 * the configuration and its Default group already serves another: name a
 * group, or create one.
 */
export class NoGroupServes extends Error {
  constructor(readonly fleetId: string) {
    super(`No group of fleet ${fleetId} serves this configuration, and its Default group serves another: name a group, or create one.`);
    this.name = "NoGroupServes";
  }
}

/**
 * `waitForRun`'s deadline passed before the run ended: the run goes on, so
 * the tool names its id (to wait again, or read it later). `lastStatus` is
 * the last poll's, null when none was made.
 */
export class RunTimedOut extends Error {
  constructor(
    readonly runId: string,
    readonly timeoutMs: number,
    readonly lastStatus: string | null,
  ) {
    super(`Test run ${runId} didn't end within ${Math.ceil(timeoutMs / 1000)} s (its last status: ${lastStatus ?? "unknown"}).`);
    this.name = "RunTimedOut";
  }
}
