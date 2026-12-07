/*
 * The CLI's version and the package's folder. The version is package.json's
 * (one source of truth: what `npm pack` ships): the build writes it into
 * dist/index.js (`__TELFLO_VERSION__`), so the bundle runs alone, even
 * copied out of its package; run from src/ (the tests), it is read from the
 * manifest one folder up. It imports only node's built-ins: the browser
 * tests import the listener, which imports this.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The package's own folder (it holds package.json and skills/). */
export const PACKAGE_ROOT: string = fileURLToPath(new URL("..", import.meta.url));

/** The build's version (esbuild's `define`); absent when run from src/. */
declare const __TELFLO_VERSION__: string | undefined;

export const VERSION: string =
  typeof __TELFLO_VERSION__ === "string"
    ? __TELFLO_VERSION__
    : (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
