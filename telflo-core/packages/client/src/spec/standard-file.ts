/*
 * telflo.json: a config's standard file in a repo's layout
 * (configs/<name>/telflo.json), beside its config.yaml and tests/.
 *
 *   {
 *     "format": 1,                     // this file's own layout: only 1
 *     "collectorVersion": "0.147.0",   // what the config is validated and tested on
 *     "configurationId": "",           // the Telflo configuration; "" (or left out): not created yet
 *     "distribution": "otelcol-contrib",
 *     "targets": {}                    // deploy targets: kept, not read yet
 *   }
 *
 * Unknown keys are refused, so a misspelled field never passes unseen.
 * Errors are StandardFileError, naming the field and never the file's text.
 */

export interface StandardFile {
  format: 1;
  collectorVersion: string;
  /** Absent when the file holds "" or nothing: the configuration isn't created yet. */
  configurationId?: string;
  distribution?: string;
  targets?: Record<string, unknown>;
}

/** A telflo.json the client can't read, naming the field. */
export class StandardFileError extends Error {
  constructor(
    message: string,
    /** The field, or undefined for the file as a whole. */
    readonly field: string | undefined = undefined,
  ) {
    super(`telflo.json: ${message}`);
    this.name = "StandardFileError";
  }
}

const KEYS = new Set(["format", "collectorVersion", "configurationId", "distribution", "targets"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseStandardFile(source: string): StandardFile {
  let raw: unknown;
  try {
    // A byte-order mark (Windows PowerShell 5's UTF-8) isn't JSON's: one is dropped.
    raw = JSON.parse(source.replace(/^\uFEFF/, ""));
  } catch {
    // Never the parser's words: they can quote the text.
    throw new StandardFileError("isn't valid JSON.");
  }
  if (!isRecord(raw)) throw new StandardFileError("must be a JSON object.");
  const unknown = Object.keys(raw).find((key) => !KEYS.has(key));
  if (unknown !== undefined) throw new StandardFileError(`${unknown} isn't a field it takes (it takes ${[...KEYS].join(", ")}).`, unknown);
  if (raw.format !== 1) throw new StandardFileError("format must be 1.", "format");
  if (typeof raw.collectorVersion !== "string" || raw.collectorVersion.trim() === "") {
    throw new StandardFileError("collectorVersion is needed (e.g. \"0.147.0\").", "collectorVersion");
  }
  const file: StandardFile = { format: 1, collectorVersion: raw.collectorVersion.trim() };
  if (raw.configurationId !== undefined && raw.configurationId !== "") {
    if (typeof raw.configurationId !== "string" || !UUID_PATTERN.test(raw.configurationId)) {
      throw new StandardFileError("configurationId isn't a configuration id: give its id, or \"\" before it's created.", "configurationId");
    }
    file.configurationId = raw.configurationId.toLowerCase();
  }
  if (raw.distribution !== undefined) {
    if (typeof raw.distribution !== "string") throw new StandardFileError("distribution must be text.", "distribution");
    file.distribution = raw.distribution;
  }
  if (raw.targets !== undefined) {
    if (!isRecord(raw.targets)) throw new StandardFileError("targets must be an object.", "targets");
    file.targets = raw.targets;
  }
  return file;
}
