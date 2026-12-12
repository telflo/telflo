# The telflo MCP server, for its developers

The user's guide is the server's own README
(`telflo-core/apps/mcp/README.md`); the security rules are
`docs/conventions/security.md`, "The telflo MCP server". It shares the
CLI's client and login (`docs/conventions/cli.md`).

Every command below runs from `telflo-core/` unless a step says otherwise,
and each block is one command.

## What it is

- **The package:** `telflo-core/apps/mcp`, published to npm as
  `@telflo/mcp` (the release's, below), version `0.1.1`, no `"private"`,
  its `repository` this one's (directory `telflo-core/apps/mcp`: npm's
  provenance checks it) and its `publishConfig` `{"access": "public"}`,
  `"license": "Apache-2.0"` (with its
  own copy of `LICENSE`), ESM, Node 22 or newer, the bin `telflo-mcp`
  (`dist/index.js`). It has no runtime dependencies: the build bundles
  everything it runs.
- **The protocol:** `@modelcontextprotocol/server` (pinned) over stdio
  (`StdioServerTransport`); its tests use `@modelcontextprotocol/client`
  over `InMemoryTransport`. Both are dev dependencies.
- **A change needs a server of 0.2.8 or newer,** as the CLI's does (the
  client's `MINIMUM_SERVER_VERSION`): an older one is the tool error
  `server_too_old`, nothing sent.
- **It reaches the API through `@telflo/client`** and finds its login
  through `@telflo/login`, as the CLI does: read from their source through
  the `@telflo/source` condition, bundled into `dist/index.js`.
  `eslint.config.js` refuses any other runtime import of `@telflo/*` in
  `apps/mcp`.
- **The layout:** `src/index.ts` (the bin), `src/main.ts` (`--version`,
  else stdio), `src/session.ts` (the login, read once at start: a client,
  or the problem every tool answers), `src/server.ts` (the `McpServer`, its
  instructions and tools), `src/instructions.ts` (sent at initialization,
  at most 60 lines, a test holds it), `src/tool.ts` (`defineTool` and the
  annotations), `src/errors.ts` (every failure as a tool error), and
  `src/tools/*.ts` (one area each: account, configurations, fleets,
  checks; `shapes.ts` holds the shared schemas). Unit tests sit beside
  their modules and run against a fake `TelfloApi`
  (`tests/support.ts`); the integration tests are in `tests/`.
- **The build:** `tsconfig.json` is the typecheck (no emit);
  `scripts/build.mjs` (esbuild) builds `dist/index.js`, one ESM file with a
  `createRequire` banner (a bundled CommonJS package calls `require`), and
  writes the bundled packages' licenses to `dist/THIRD-PARTY-NOTICES.txt`.

## A tool

Each tool is one `defineTool` call: a snake_case name, a title, a
description written for the model (what it does, what to pass, which tool
comes next), a strict input schema with snake_case arguments, an output
schema, and annotations (`READ`, `WRITE`, `WRITE_IDEMPOTENT`). Its run
calls one `TelfloApi` method or one workflow and returns the reply; an API
reply's schema is a loose object, so a field the API adds passes through.

- A failure is never thrown to the SDK: `errors.ts`' `failureOf` turns it
  into `isError: true` with `structuredContent: { error: { message, code,
  status } }`, naming the tool or argument that is the way on. A new
  error from the client gets its words there.
- An outcome the model should act on (an invalid YAML on push, validate
  or lint; a failed test run; a run still going after `wait_seconds`) is a
  result, not an error.
- A choice is held to the OpenAPI document's enum at compile time
  (`src/choices.ts`' `everyOf`, as the CLI's).
- No tool returns a secret (an install command, a bearer, a token), and
  none reads a file.

## Build and run from the checkout

```bash
npm run build -w @telflo/mcp
```

```bash
node apps/mcp/dist/index.js --version
```

To try it in Claude Code against a development server, log in with the
CLI first (`telflo login --server http://localhost:<port>`), then:

```bash
claude mcp add telflo-dev -- node "$PWD/apps/mcp/dist/index.js"
```

## Test

The unit tests and the integration tests are the vitest project `mcp`.
The integration tests run the real API in process
(`../cli/tests/api-harness.ts`, shared with the CLI) with stand-in
validator, tester and evaluator services, so they need the test database
(`docs/conventions/testing.md`, "Local setup"). Each file gets a temporary
config folder and the `TELFLO_*` variables blanked
(`packages/login/src/testing/setup.ts`), so no test reads a developer's
login.

```bash
npx vitest run --project mcp --maxWorkers=1 --minWorkers=1
```

`@telflo/login`'s tests are the project `login`:

```bash
npx vitest run --project login
```

## The package check

```bash
bash ../scripts/check-cli-package.sh --workspace mcp
```

The CLI's check (`docs/conventions/cli.md`), for this package: the tarball
holds only `package.json`, `README.md`, `LICENSE` and `dist/**`; its
manifest is `@telflo/mcp`, `Apache-2.0` and `bin.telflo-mcp`, has no
`"private"`, names this repository and the `publishConfig` `{"access":
"public"}` and nothing more, with no dependency at all; no
`dist/**/*.js` imports `@telflo/`; it installs
alone, offline, into a prefix of its own, the installed
`telflo-mcp --version` prints the package's version, and so does
`dist/index.js` copied alone into an empty folder. The full suite's
static gates run `mcp-build` and `mcp-package` after the CLI's.

## Releasing

The release publishes the MCP server as it publishes the CLI
(`docs/conventions/cli.md`, "Releasing"; `docs/releasing.md`): one tarball
packed per release, checked by the stack smoke's package check, published
to npm with the dist-tag `next` by the stage (trusted publishing, with
provenance), and moved to `latest` by the finalize. **Each publish happens
only on the maintainers' explicit yes** (the tag, the stage's approval, the
finalize's), and no agent writes to a registry. When the server changed
since its last release, the release's pull request bumps `version` in
`apps/mcp/package.json` (npm never takes a version twice); the build writes
it into `dist/index.js`, where `--version` and the server's
`serverInfo.version` read it. An unchanged server keeps its version. A
stage abandoned after its publish leaves its version spent on npm under
`next`: the fix is the next patch version.
