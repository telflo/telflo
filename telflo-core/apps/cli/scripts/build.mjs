/*
 * The CLI's build: dist/index.js, one ESM file holding src/index.ts and what
 * it imports, @telflo/client (read from its source, the `@telflo/source`
 * condition) and openapi-fetch included, so the tarball installs alone with
 * commander and yaml as its only dependencies. The licenses of the
 * third-party code inside the bundle ship beside it, in
 * dist/THIRD-PARTY-NOTICES.txt. `npm run build` runs it; `prepack` too.
 */

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");

/** The packages whose code the bundle holds, besides the workspace's own. */
const BUNDLED = ["openapi-fetch"];

rmSync(dist, { recursive: true, force: true });
await build({
  entryPoints: [join(root, "src/index.ts")],
  outfile: join(dist, "index.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  conditions: ["@telflo/source"],
  external: ["commander", "yaml"],
  logLevel: "warning",
});

const require = createRequire(join(root, "package.json"));
const notices = BUNDLED.map((name) => {
  const folder = dirname(require.resolve(`${name}/package.json`));
  const { version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  return `${name} ${version}\n\n${readFileSync(join(folder, "LICENSE"), "utf8").trim()}\n`;
});
writeFileSync(join(dist, "THIRD-PARTY-NOTICES.txt"), `dist/index.js holds the code of these packages, under their licenses.\n\n${notices.join("\n---\n\n")}`);
