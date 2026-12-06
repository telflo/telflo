/*
 * The CLI's version, read from its own package.json at run time (one
 * source of truth: what `npm pack` ships), and the package's folder. From
 * `src/version.ts` and from the bundled `dist/index.js` alike, the package
 * is one folder up. It imports only node's built-ins: the browser tests
 * import the listener, which imports this.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The package's own folder (it holds package.json and skills/). */
export const PACKAGE_ROOT: string = fileURLToPath(new URL("..", import.meta.url));

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

export const VERSION: string = manifest.version;
