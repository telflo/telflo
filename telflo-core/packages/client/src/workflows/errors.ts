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
