# @telflo/client

A typed client of the Telflo public API, and the workflows the Telflo CLI
and MCP server share.

It speaks `/api/public/v1` of Telflo 0.2.7 and later, and needs Node.js 22
or later. It isn't on npm yet: in this repository, a workspace depends on it
as `"@telflo/client": "*"`.

## Layers

| Layer | What it is |
|---|---|
| `generated/` | The API's request and reply types, generated from its OpenAPI document (`npm run generate`). |
| `api/` | `createTelfloApi`: one method per operation, over `fetch`, with the token, the organization header, up to 3 retries after a `429`, timeouts and a reply size cap. |
| `workflows/` | `createWorkflows`: the steps that take several calls or a choice, such as pushing a version and publishing it, or running a test spec and waiting for it. |
| `spec/` | The test spec format: `parseTestSpec` reads one into what `POST /test-runs` takes. |

Each workflow only calls public operations. It writes nothing to a console,
a file or the environment: each choice it made is in its result, and each
problem is a typed error.

## The API

```ts
import { createTelfloApi } from "@telflo/client";

const api = createTelfloApi({
  baseUrl: "https://telflo.example.com",
  token: process.env.TELFLO_TOKEN,
  // A personal token names the organization it acts in; a service account's token needs none.
  organizationId: "6a1c0d6e-1c1f-4f7e-9d1e-0c9b8a7f6e5d",
});

const me = await api.session.whoami();
for (const configuration of await api.configurations.listAll()) {
  const first = await api.configurations.getVersion(configuration.id, 1);
  console.log(configuration.name, first.status);
}
```

The methods are grouped by resource (`configurations`, `validationPipelines`,
`fleets`, `flows`, `testRuns` and others), and `TELFLO_API_OPERATIONS` maps
each operation of the OpenAPI document to its method. Bodies and replies
are the document's types: `BodyOf<"createConfiguration">` and
`ReplyOf<"getTestRun">`. The organization header is never sent to the
operations that act in no organization: `/health`, `/whoami`, `/orgs`, the
anonymous validate and the flows.

## The workflows

```ts
import { createTelfloApi, createWorkflows, parseTestSpec } from "@telflo/client";
import { readFile } from "node:fs/promises";

const workflows = createWorkflows({ api });

// Save a text as the configuration's next version, validated, and publish it.
const pushed = await workflows.pushVersion({ configurationId, yaml, target: "new", publish: true });
if (pushed.status === "invalid") console.error(pushed.errors);

// Run a test spec against the latest version, its rules saved on the version first.
const spec = await parseTestSpec(await readFile("logs.test.yaml", "utf8"), {
  readFile: (path) => readFile(path, "utf8"),
});
const started = await workflows.runTests({ spec, source: { configurationId }, rules: "save" });
const run = await workflows.waitForRun(started.runId, { timeoutMs: started.waitTimeoutMs });
console.log(run.status, run.validationResults);
```

The others are `pullVersion`, `rulesOf`, `collectorOf`, `createGroup` and
`assignVersion`. A version left out is the latest (or, for a fleet, the
highest published), and the result says which was chosen.

## The server's release

A server of 0.2.8 or newer names its release in each reply to an accepted
token (`Telflo-Version`, `TELFLO_VERSION_HEADER`; `dev` for a development
build). Before an operation that changes something (`TELFLO_API_CHANGES`),
the client needs that release: with no reply naming it yet, it asks
`/whoami` first, and a server older than `MINIMUM_SERVER_VERSION`, or one
that names none, is `TelfloServerVersionError`, the change never sent.
Reads, and the checks that change nothing (validate, lint), go to any
server. `checkServerVersion: false` turns the check off (a test of the
requests themselves).

## Errors

| Error | When |
|---|---|
| `TelfloApiError` | The API refused: `status`, the error envelope's `code` (null when the reply wasn't one) and `details`, and `retryAfterSeconds` after a `429` the client stopped retrying. |
| `TelfloTransportError` | No usable reply: `kind` is `timeout`, `unreachable`, `redirect` (never followed), `reply_too_large` or `invalid_reply`. |
| `TelfloArgumentError` | Refused before its request is sent, such as an id of `.` or `..`. |
| `TelfloServerVersionError` | A change refused before it was sent: the server is older than `MINIMUM_SERVER_VERSION` (0.2.8). `serverVersion` is the release it named, or null when it named none. |
| `TestSpecError` | A test spec the client can't read: `field` names where (`rules[1].context`). `specRuleRefusal` turns the API's refusal of a spec's rule into one. |
| The workflows' own | `SavedNotPublished`, `NoSuchVersion`, `NothingPublished`, `AmbiguousGroup`, `NoGroupServes` and `RunTimedOut`, each naming the step. |

A message is safe to print: control characters are removed, and its length
is capped.

## Development

From `telflo-core`:

```sh
npm run generate -w @telflo/client          # the types, after the OpenAPI document changes
npm run check:generated -w @telflo/client   # fails when they are out of date
npx vitest run --project client             # its unit tests
```

Its tests against the real server are in the API, at
`apps/api/src/modules/public-api/client.integration.test.ts`. The API reads
this package from source through the `@telflo/source` export condition, so
they run without a build.

## License

Apache-2.0
