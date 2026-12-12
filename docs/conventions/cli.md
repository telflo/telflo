# The telflo CLI, for its developers

The user's guide is the CLI's own README
(`telflo-core/apps/cli/README.md`); the security rules are
`docs/conventions/security.md`, "The telflo CLI".

Every command below runs from `telflo-core/` unless a step says otherwise,
and each block is one command.

## What it is

- **The package:** `telflo-core/apps/cli`, published to npm as
  `@telflo/cli` (the release's, below), version `0.3.2`, no `"private"`,
  its `repository` this one's (`git+https://github.com/telflo/telflo.git`,
  directory `telflo-core/apps/cli`: npm's provenance checks it) and its
  `publishConfig` `{"access": "public"}`, `"license": "Apache-2.0"` (as the repository, with its own
  copy of `LICENSE` so the tarball carries it), ESM, Node 22 or newer, the
  bin `telflo` (`dist/index.js`). It declares no runtime dependency:
  `commander` and `yaml` are pinned dev dependencies, bundled into
  `dist/index.js` with everything else it runs.
- **It reaches the API through `@telflo/client`** (`packages/client`),
  never its own requests: each command calls a workflow or one `TelfloApi`
  method (`src/client.ts` makes them for a login, with the CLI's
  User-Agent, its stderr note per 429 wait and the HTTPS rule). The
  client is a dev dependency, read from its source through the
  `@telflo/source` condition (`tsconfig.json`'s `customConditions`, a
  vitest alias), and the build bundles it into `dist/index.js`, so a
  tarball installs alone. `eslint.config.js` refuses any other runtime
  import of `@telflo/*` in `apps/cli` (`import type` only; the inline
  `import { type X }` form leaves a runtime import under
  `verbatimModuleSyntax`), and the package check searches `dist/`. Body
  and reply types come from the client (`BodyOf`, `ReplyOf`); a flag's
  choices are held to the OpenAPI document at compile time
  (`src/choices.ts`); the limits are the API's to check. A change goes
  only to a server of 0.2.8 or newer (the client's
  `MINIMUM_SERVER_VERSION`, read from `Telflo-Version`): an older one is
  `server_too_old`, exit 1, nothing sent.
- **The layout:** `src/index.ts` (the bin, three lines), `src/program.ts`
  (the root command, `--json`, `-V`), `src/client.ts` (the client for a
  login), `src/context.ts` (the client for the login a command runs
  with), `src/output.ts` (exit codes, each client
  error's ending, `emit`, `printTable`, `terminalText`, `withoutTokens`),
  `src/login-listener.ts` and `src/login-browser.ts` (the browser login),
  `src/commands/*.ts` (one area each: they call the client and print),
  `src/ops/*.ts` (each area's flags, bodies and words: no requests, no
  printing), and `skills/telflo-cli/` (the agent skill `telflo skills
  install` copies). Unit tests sit beside their modules and run against a
  fake `TelfloApi` (`tests/fake-api.ts`), so they never see HTTP; the
  integration tests and their harness are in `tests/` (never built, never
  packed).
- **The build:** `tsconfig.json` is the typecheck (NodeNext, no emit,
  `src/` and `tests/`); `scripts/build.mjs` (esbuild) builds
  `dist/index.js`, one ESM file holding the client, the login,
  `openapi-fetch`, `commander` and `yaml` (with a `createRequire` banner,
  since a bundled CommonJS package calls `require`), its version written
  in (`define`), and writes the bundled packages' licenses to
  `dist/THIRD-PARTY-NOTICES.txt`. The file needs nothing beside it: copied
  alone, `node telflo.js` runs (only `skills install` needs the package's
  `skills/` folder, and says so without it).

- **The login is `@telflo/login`'s** (`packages/login`, private, read
  from its source and bundled as the client is), shared with the MCP
  server so both find and check a login alike: `credentials.ts` (the
  credentials file), `server.ts` (the origin and HTTPS rules), `ids.ts`
  (an id's canonical form) and `login.ts` (`resolveLogin`: `TELFLO_TOKEN`,
  `TELFLO_SERVER` and `TELFLO_ORG`, else the stored login;
  `organizationOf`: the organization a person's token acts in). It throws
  `LoginError` with a kind (`usage`, `auth` or `failure`), which
  `output.ts` maps to exit 2, 3 and 1. Its tests are the vitest project
  `login`, with a temporary config folder per file as the CLI's.

## Build and run from the checkout

```bash
npm run build -w @telflo/cli
```

`build` empties `dist/` first, then bundles `src/index.ts` and what it
imports (tests aren't); `prepack` runs it, so a tarball never holds a
stale `dist/`. Run the
build with `node`, with a config folder and a HOME of your own so it never
reads or writes your real login:

```bash
mkdir -m 700 /tmp/telflo-cli-dev
```

```bash
HOME=/tmp/telflo-cli-dev TELFLO_CLI_CONFIG_DIR=/tmp/telflo-cli-dev node apps/cli/dist/index.js --help
```

Against the local stack, log in through its gateway (plain `http://` is
allowed for `localhost`, `127.0.0.0/8` and `[::1]` only; the page it opens,
`/cli-auth`, is the stack's web app):

```bash
HOME=/tmp/telflo-cli-dev TELFLO_CLI_CONFIG_DIR=/tmp/telflo-cli-dev node apps/cli/dist/index.js login --server http://localhost:50080
```

`TELFLO_CLI_CONFIG_DIR` keeps a local and a hosted login side by side.
Never point a probe at the default server (`https://telflo.com`): a test
or probe of the default names a loopback stand-in with `--server`.

## Test

The CLI's tests are the vitest project `cli`. Its integration tests run
the real API in process (`tests/api-harness.ts`, which the MCP server's
integration tests share, and `tests/harness.ts`, which adds `runCli`:
`buildServer` on the test
database, listening on `127.0.0.1:0`, the client on real `fetch`, tokens
made by the API's own helpers), so they need the test database as every
API integration test does (`docs/conventions/testing.md`, "Local setup").
`tests/setup.ts` blanks `TELFLO_TOKEN`, `TELFLO_SERVER`, `TELFLO_ORG` and
`TELFLO_CONFIG_DIR`, and points `TELFLO_CLI_CONFIG_DIR`, `XDG_CONFIG_HOME`
and `HOME` at a temporary folder per file.

```bash
npx vitest run --project cli --maxWorkers=1 --minWorkers=1
```

Always single-worker: the project's integration files share one database,
and `fileParallelism: false` doesn't hold when vitest runs them from the
root (two files at once deadlock). One file, or a few:

```bash
npx vitest run --project cli --maxWorkers=1 --minWorkers=1 apps/cli/src/commands/skills.test.ts
```

`apps/cli/src` meets the coverage floors on its own (the root's
`vitest.config.ts` excludes `src/index.ts` and `tests/`):

```bash
npx vitest run --project cli --maxWorkers=1 --minWorkers=1 --coverage --coverage.include='apps/cli/src/**'
```

The rules the tests keep (`docs/conventions/security.md`): a token, a
bearer or an install command is checked with boolean canaries only, the
canary before any comparison of a command's output; the listener is
tested with real loopback requests; nothing reads the user's own
`~/.config/telflo` or `~/.telflo`. The browser login's end-to-end spec is
`e2e/cli-auth.e2e.ts` (the web's suite; it starts the CLI's own listener
module).

## The package check

```bash
bash ../scripts/check-cli-package.sh
```

(`--workspace mcp` checks the MCP server's package the same way:
`docs/conventions/mcp.md`.)

It packs `@telflo/cli` (`npm pack`, which builds it) with a temporary HOME,
npm config and `TELFLO_CLI_CONFIG_DIR` (or, with `--tarball <file>`, checks
that tarball: the release's stack smoke checks the one it publishes), then
checks:
- the tarball holds only `package.json`, `README.md`, `LICENSE`, `dist/**`
  and `skills/**` (no declarations, maps, build info or tests);
- its manifest is `@telflo/cli`, `Apache-2.0` and `bin.telflo`, has no
  `"private"`, names this repository (with its directory) and the
  `publishConfig` `{"access": "public"}` and nothing more, and declares no
  runtime dependency; no `dist/**/*.js` imports `@telflo/`;
- it installs alone, `-g --offline` into a prefix of its own, with an empty
  npm cache, and its `node_modules` holds nothing;
- the installed `telflo -V` prints the package's version and `--help`
  exits 0, with an empty environment but `PATH`;
- `dist/index.js` copied alone into an empty folder prints the same
  version.

`--keep <dir>` installs into `<dir>` (empty or new) and keeps it: the stack
smoke's `TELFLO_SMOKE_CLI` is then `<dir>/lib/node_modules/@telflo/cli/dist/index.js`.
It never publishes, logs in or writes to a registry. The full suite's
static gates run `cli-build` (`npm run build -w @telflo/cli`) and
`cli-package` (this check with `--keep`) after the web's build.

## The stack smoke

`scripts/smoke-test-stack.sh` drives the CLI through the gateway of a
running stack (`docs/conventions/testing.md`, "The smoke's CLI steps"). It
runs the CLI `TELFLO_SMOKE_CLI` names, by default the checkout's
`telflo-core/apps/cli/dist/index.js`, so build it first when running the
smoke by hand; the full suite names the package check's install. The smoke
fails at once when the CLI is missing or its `-V` fails.

## Installing a build by hand (the walkthrough)

A release is installed from npm (`npm i -g @telflo/cli`; a stage's from
`@telflo/cli@next`, `docs/releasing.md`). A build of this checkout is
installed from its tarball into a prefix of its own, so it never replaces
another `telflo` bin on the `PATH`:

```bash
mkdir -p /tmp/telflo-cli-pack
```

```bash
npm pack -w @telflo/cli --pack-destination /tmp/telflo-cli-pack
```

```bash
npm install -g --prefix /tmp/telflo-cli-install /tmp/telflo-cli-pack/telflo-cli-0.3.2.tgz
```

```bash
/tmp/telflo-cli-install/bin/telflo -V
```

## Releasing

The release publishes the CLI (`docs/releasing.md`): the tag's run packs
`@telflo/cli` once (`scripts/release/npm.sh pack`), the stack smoke installs
that tarball, and the stage publishes it to npm with the dist-tag `next`,
through npm's trusted publishing (the job's OIDC token, no npm token; npm
attaches the provenance); the finalize then moves `latest` to it. **Each
publish happens only on the maintainers' explicit yes**: the tag's push,
the stage's approval and the finalize's. No agent runs `npm publish`, `npm
login`, `npm adduser`, `npm token`, `npm dist-tag`, `npm deprecate` or any
other registry write. npm's unscoped `telflo` package is an older,
unrelated CLI another account holds: this one is `@telflo/cli`.

For a release:

1. **The version:** when the CLI changed since its last release, bump
   `version` in `apps/cli/package.json` in the release's pull request (npm
   never takes a version twice, even after an unpublish: the tag's run
   fails when npm holds it with other bytes). The build writes
   `package.json`'s version into `dist/index.js`, which `telflo -V`
   prints; `src/version.test.ts` checks the source reads the same and
   pins the number, so it changes with the bump. An unchanged CLI keeps
   its version: its tarball is the same bytes, and npm isn't asked again.
2. **The hosted server:** the CLI has no default server, but
   `https://telflo.com` is the one most people will name: it must answer
   the platform's `/api/public/v1/whoami`, and `/cli-auth` must be live
   there.
3. **The gates:** the cli project's tests with its coverage, typecheck,
   lint, the naming check, the license check, and `bash
   ../scripts/check-cli-package.sh`; the release's own stack smoke runs
   the tarball it publishes.
4. **The contents:** `npm pack --dry-run -w @telflo/cli` lists only
   `package.json`, `README.md`, `LICENSE`, `dist/**` and `skills/**`; the
   README and the skill describe this version's commands.
5. **A stage abandoned after its publish** leaves its version on npm under
   `next`, spent: the fix ships as the next patch version
   (`docs/releasing.md`, "When a run fails").

The MCP server (`apps/mcp`, `docs/conventions/mcp.md`) shares
`@telflo/client` and `@telflo/login` with the CLI, not this package.
