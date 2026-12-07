/*
 * The MCP server's version, package.json's (one source of truth: what `npm
 * pack` ships). The build writes it into dist/index.js
 * (`__TELFLO_VERSION__`), so the bundle runs alone, even copied out of its
 * package; run from src/ (the tests), it is read from the manifest one
 * folder up.
 */

import { readFileSync } from "node:fs";

/** The build's version (esbuild's `define`); absent when run from src/. */
declare const __TELFLO_VERSION__: string | undefined;

export const VERSION: string =
  typeof __TELFLO_VERSION__ === "string"
    ? __TELFLO_VERSION__
    : (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
