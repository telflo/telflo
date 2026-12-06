/*
 * The MCP server's version, read from its own package.json at run time (one
 * source of truth: what `npm pack` ships). From `src/version.ts` and from
 * the bundled `dist/index.js` alike, the manifest is one folder up.
 */

import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

export const VERSION: string = manifest.version;
