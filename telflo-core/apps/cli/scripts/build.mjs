/*
 * The CLI's build: dist/index.js, one ESM file holding src/index.ts and
 * everything it imports: @telflo/client and @telflo/login (read from their
 * source, the `@telflo/source` condition), openapi-fetch, commander and
 * yaml. The tarball declares no dependency, so it installs offline, and
 * `node dist/index.js` runs with nothing beside it. The licenses of the
 * third-party code inside the bundle ship beside it, in
 * dist/THIRD-PARTY-NOTICES.txt. `npm run build` runs it; `prepack` too.
 */

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

rmSync(dist, { recursive: true, force: true });
const result = await build({
  entryPoints: [join(root, "src/index.ts")],
  outfile: join(dist, "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  conditions: ["@telflo/source"],
  // A CommonJS package inside the bundle (commander, yaml) calls require: an ES module has none, so one is made.
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
  // The version, written in, so the bundle never reads package.json (src/version.ts).
  define: { __TELFLO_VERSION__: JSON.stringify(version) },
  metafile: true,
  logLevel: "warning",
});

// Every package whose code the bundle holds (the workspace's own aside), found from the bundle's own inputs
// (paths relative to the working folder, which esbuild's metafile uses), as the MCP server's build finds them.
const folders = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const match = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input);
  if (match !== null) folders.set(match[2], resolve(match[1]));
}
const notices = [...folders.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, folder]) => {
  const { version: bundledVersion, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const file = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license"].map((each) => join(folder, each)).find((path) => {
    try {
      readFileSync(path);
      return true;
    } catch {
      return false;
    }
  });
  if (file === undefined) throw new Error(`${name} ships no license file to copy into the notices`);
  return `${name} ${bundledVersion} (${license})\n\n${readFileSync(file, "utf8").trim()}\n`;
});
writeFileSync(join(dist, "THIRD-PARTY-NOTICES.txt"), `dist/index.js holds the code of these packages, under their licenses.\n\n${notices.join("\n---\n\n")}`);
