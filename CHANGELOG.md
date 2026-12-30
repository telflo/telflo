# Changelog

Every release, newest first, in the
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style. Each
release's images, Helm chart and Compose install are on its
[GitHub release](https://github.com/telflo/telflo/releases).

## 0.2.11 - 2026-12-29

### Added

- **Configuration rollback**, a setting per organization (Settings ›
  Organization; only an admin changes it) that a new fleet takes when it
  is created. "Telflo rolls back" is the default: a collector that fails
  to apply a configuration is sent the last one that worked. "No
  rollback" leaves it as it is. "Supervisor rolls back" has the
  collector's own supervisor go back (see below). A fleet's mode can't
  change afterwards; its header shows "Rollback: <mode>", and the New
  Fleet dialogs show the mode the fleet will get. The public API's
  replies are unchanged.
- **Supervisor rolls back** installs write the supervisor's own rollback
  keys, `agent.config_apply_timeout: 30s` and
  `agent.automatic_config_rollback: true`, and the non-identifying
  attribute `telflo.supervisor_rollback: "true"`. The other modes
  write none of them. The collector version has a floor: 0.161.0 on
  Linux, the first supervisor that keeps a last working configuration
  with Telflo's settings; 0.163.0 on containers and Kubernetes, the first
  image built with the entrypoint that reads the mode (`CONFIG_ROLLBACK_MODE`, a name no
  group variable can take). An assignment below the floor is refused
  (400), and so is an install below it (409); the pickers and install
  sections show the floors. The supervisor-collector chart is 0.3.0, with
  a new value, `configRollback`. A set of your own install templates needs
  the two placeholders `${SUPERVISOR_ROLLBACK_AGENT_LINES}` and
  `${SUPERVISOR_ROLLBACK_ATTRIBUTE_LINES}` (see
  [docs/configuration.md](docs/configuration.md)).
- **Rolled back**, a collector state shown with a warning dot: its latest
  configuration, with its variables filled in, failed, and it went back to
  the last one that worked. It
  counts in the fleet list's Configuration Sync and the fleet page's
  Version drift.
- A collector's **Effective Version** is what it actually runs: after a
  rollback, the version it went back to, while Target Version still
  names the one assigned. The collectors grid's Version column becomes
  two, Target Version and Effective Version, each with its meaning as
  its tooltip. The API's collector replies carry it as
  `effective.publishedVersionId` and `effective.version`.
- **Retry configuration**, a button in a collector's details for a Rolled
  back or Failed collector, sends it the configuration again
  (`POST /api/v1/organizations/{organizationId}/fleets/{fleetId}/collectors/{collectorId}/retry`).
  Any member may retry; it is audited as `collector.retried`.

### Changed

- The opamp-server is 0.4.1 (was 0.3.3), in the Helm chart, the Compose
  install and the development stack, and telflo now needs 0.4.0 or later. The chart
  and the Compose install upgrade both together; if you run the
  opamp-server yourself, upgrade it before the API or with it, because
  this API can't read an older opamp-server's fleets. Its `opamp.outcome`
  span attribute changed (`config_redelivered` is gone): a dashboard or
  alert keyed on it must change.
- **Rollbacks are on for existing fleets.** After the opamp-server 0.4.0
  upgrade every existing fleet reads "Telflo rolls back": a collector that
  fails a new configuration is sent the last one it ran. Before, it was
  left failing. A fleet's mode can't change; to keep the old behavior,
  create a fleet in "No rollback" mode and move its collectors there.
- Deleting a configuration no longer deletes its published versions from
  the opamp-server, which 0.4.0 removed the endpoint for.
- **Collector versions: 0.162.0 to 0.166.0 are offered, and 0.166.0 is the
  default** (was 0.162.0). Upstream's 0.163.0 has no collector binaries, so
  that line is 0.163.2. 0.167.0 is skipped: its supervisor's configuration
  rollback fails. 0.159.0 to 0.161.0 are no longer offered:
  - **0.159.0 and 0.160.0**: before 0.161.0, Telflo's installs never
    reported configuration status. Their collectors keep running and
    sending telemetry, but show Pending pickup and can't roll back.
  - **0.161.0** works, and is retired to keep the validator and testing
    images to five collectors.

  Reinstall each collector on 0.159.0 to 0.161.0 on an offered version
  (publish a version of its configuration on one first). A collector reinstalled with the same
  identity (its supervisor's storage kept) still reads Pending pickup
  until it is assigned a configuration that differs, even by a comment:
  assign a changed configuration after reinstalling, or reinstall with a
  fresh identity. The published images for 0.159.0 to 0.161.0 stay where
  they are. 0.162.0's image predates the entrypoint that reads the
  rollback mode, so "Supervisor rolls back" containers and Kubernetes
  installs need 0.163.2 or later. A configuration version pinned to a retired version keeps its
  pin, shown as `(deprecated)`.
- The 20 built-in flows are pinned to 0.166.0 (they were on 0.162.0, and
  eight on 0.159.0). A flow whose pin an admin changed keeps it.
- The basic auth extension is `basic_auth` from 0.166.0 (was
  `basicauth`): the palette writes the new name on a version pinned at or
  after it, and the old name still works.
- The OTTL checks use the OTTL of 0.166.0, `pkg/ottl` v1.5.0 (`pkg/ottl`
  has its own versions since 0.164.0), so the public API's OTTL lint
  answers `"ottlVersion": "v1.5.0"`.
- Upstream changes to know before moving a configuration to a newer
  version: 0.163.0 refuses a single string where an OTTL function takes a
  list (`keep_keys(attributes, "x")`); 0.165.0 removes the `transform`
  processor's `flatten_data` and the Elasticsearch exporter's
  `mapping::mode`, `retry::max_requests` and `*_dynamic_index`, and
  refuses again the unknown keys 0.160.0 to 0.164.0 let through in
  sections with HTTP client settings (resource detection's
  `client_config`, some Datadog keys).

### Fixed

- Duplicating a component with a name other than a number, such as
  `otlp/edge`, labeled the copy "OTLP (edge) (2)" on the canvas, and the
  label changed to "OTLP (2)" after a reload. The copy is labeled
  "OTLP (2)" from the start.

## 0.2.10 - 2026-12-19

### Changed

- **`install.sh` needs `--agent-url`**, the address collectors use to
  reach the machine, such as `http://192.168.1.20:51234`. It used to
  default to `http://localhost:51234`, which no collector in Docker or
  Kubernetes can reach, even on the same machine: such a collector ran
  but never connected. The README's Quick start writes
  `--agent-url http://YOUR_IP:51234`, and `install.sh` and `setup.sh`
  refuse `YOUR_IP` left in it.
- The Compose install publishes the agent endpoint on its own address,
  `TELFLO_AGENT_BIND_ADDRESS` (`setup.sh --agent-bind`): by default
  `0.0.0.0` for an `http` agent URL to another host than the loopback or
  `host.docker.internal`, else `TELFLO_BIND_ADDRESS`, as before. The
  gateway stays on `TELFLO_BIND_ADDRESS`, so `http://localhost:8080` keeps
  working while collectors connect from the network. An `.env` written
  before it has no `TELFLO_AGENT_BIND_ADDRESS` and keeps both ports on
  `TELFLO_BIND_ADDRESS`.
- `setup.sh` says when the agent URL is the loopback (only collectors
  installed directly on the machine reach it), and when the agent
  endpoint listens on every address in plain http.

## 0.2.9 - 2026-12-16

### Added

- The Helm chart's `gateway.service.nodePort`: the gateway Service's node
  port, for type NodePort or LoadBalancer, so a load balancer made outside
  the cluster (by Terraform, say) can target a known port. Null, the
  default, lets Kubernetes pick one, as before; with type ClusterIP the
  chart refuses it.

### Security

- The opamp-server is 0.3.3 (was 0.3.2), in the Helm chart, the Compose
  install and the development stack. It is built with Go 1.27.5 and
  `golang.org/x/net` 0.65.0, which fix the vulnerabilities govulncheck
  reports in 0.3.2's build, two of them in its HTTP/2 server
  (GO-2026-7037, -7038, -7039, -7049, -7051, -7052). No schema or API
  change.

## 0.2.8 - 2026-12-13

### Added

- The README's CLI and MCP server sections: what each does, how to install
  it and where its help is.
- A note in the README's quick start on the agent URL: its default,
  `http://localhost:51234`, reaches only collectors running directly on
  the machine; a collector in a container (a fleet's Docker install) on
  Docker Desktop needs `--agent-url http://host.docker.internal:51234`.
- The public API names the server's release in every reply to a token it
  accepted: `Telflo-Version`, such as `0.2.8`, or `dev` for a development
  build (the API image sets `TELFLO_RELEASE_VERSION` from the version it
  is built as). An anonymous caller gets none.

### Changed

- The `telflo` CLI is `@telflo/cli` 0.3.2 and the MCP server
  `@telflo/mcp` 0.1.2, with the changes and fixes below. Against a 0.2.7
  server, keep CLI 0.3.1 and MCP 0.1.1 to make changes.
- The `telflo` CLI, the MCP server and `@telflo/client` send a change
  (push, publish, create, assign, install, a test run) only to a server of
  0.2.8 or newer, which they learn from `Telflo-Version` (asking `/whoami`
  first when nothing has named it yet). Against an older server a change
  is refused before it is sent, `server_too_old` (the CLI's exit 1):
  before 0.2.8, adding a version saved its YAML without validating it, so
  `telflo config push --new --publish` could publish YAML nobody checked.
  Reads, `validate` and `ottl lint` work with any server.

### Removed

- The playground (`/playground`, `/playground/editor`) and the public
  editor (`/public-editor`), with their setting, `TELFLO_PLAYGROUND`
  (Helm: `site.playground`). **Before upgrading with Helm, delete
  `site.playground` from your values:** the chart now refuses it. A
  `TELFLO_PLAYGROUND` line left in Compose's `.env` is ignored.
  `TELFLO_ANONYMOUS_VALIDATE` stays.
- The flows read without signing in (`GET /api/v1/flow-showcase`,
  `/api/v1/published-flows` and `/api/v1/published-flows/{slug}`), with
  their setting, `TELFLO_PUBLIC_FLOWS` (Helm: `site.publicFlows`): only the
  playground read them. **Before upgrading with Helm, delete
  `site.publicFlows` from your values** too. The signed-in flows and the
  public API's `/flows` (the CLI's `telflo flows`) are unchanged.

### Fixed

- `telflo config push --version N` and the MCP server's
  `push_configuration_version` to a published version said the version
  "changed while it was being pushed" and to push again, which failed the
  same way every time. They now say the version is published and to push
  it as a new version (`--new`, or `target: "new"`).
- With `TELFLO_TOKEN`, one failed lookup of the token's kind (a network
  error, a 503) no longer fails every organization-scoped MCP tool until
  the server restarts: the next call asks again.
- `telflo login` on Windows lost the first line typed after the browser
  flow's hidden prompt: the organization number vanished and the login
  ended with "Nothing was entered.", unless `--org` was given. The CLI's
  visible prompts now read the terminal the way the hidden one does.
- A fleet's Docker install command maps `host.docker.internal` to the host
  (`--add-host=host.docker.internal:host-gateway`) when the agent endpoint
  names it, so the collector reaches it even when Docker's DNS is set
  elsewhere (8.8.8.8, say), which can't resolve that name. Commands for any
  other endpoint are unchanged.

## 0.2.7 - 2026-12-09

### Added

- `@telflo/client` (`telflo-core/packages/client`), not yet published: a
  typed client of the public API, with one method per operation of its
  OpenAPI document and types generated from it, the test spec format, and
  the workflows the CLI and the MCP server share. The `telflo` CLI and the
  MCP server are built on it. Its first workflows pull a configuration's
  version, push a text as a draft's new text or as the next version
  (validated, and published if asked), read and save a version's
  validation rules, find the collector a version is pinned to, to
  validate or test a local file on it, create a fleet's group or assign a
  named group a named published version, and run a test spec on a text or
  a stored version (its rules, saved first, or the version's saved ones)
  and wait for the run to end.
- The Telflo MCP server (`telflo-core/apps/mcp`, published to npm as
  `@telflo/mcp` 0.1.1, bin `telflo-mcp`): Telflo's configurations, validation, OTTL lint,
  pipeline tests, flows and fleets as 20 tools for an AI assistant such as
  Claude Code or Claude Desktop, over stdio. It acts with the `telflo`
  CLI's login (`telflo login`) or `TELFLO_TOKEN`, `TELFLO_SERVER` and
  `TELFLO_ORG`, through `@telflo/client`, so it and the CLI act alike. No
  tool returns an install command (it holds the fleet's credentials):
  that stays `telflo fleet install`. An assistant runs it with `npx -y
  @telflo/mcp`, with no dependencies to download (its README).
- `@telflo/login` (`telflo-core/packages/login`), private: the CLI's
  login (the credentials file, the server and HTTPS rules, the
  environment's token), shared by the CLI and the MCP server.
- Public API: concurrent edits of configurations and versions. Every reply
  of one configuration or one version carries an `ETag`, and their writes
  (`PATCH` of a configuration or a version, and a version's publish) take
  `If-Match`: a tag the resource no longer has answers
  `412 precondition_failed`, writing nothing. Without `If-Match` a write is
  unchecked, as before. A create's `201` carries `Location`.
- Public API: `GET /configurations/{id}/versions?status=draft` or
  `?status=published` lists only the drafts or only the published versions.
- Public API: each of a test run's `validationResults` names its rule:
  `name`, the rule's name when the run was queued (`""` for an unnamed
  rule), and `position`, its place in the run from 1. The OpenAPI
  document now describes each result's `detail` by its `kind`, with its
  counts.
- Public API: `GET /fleets/{id}` reads one fleet, as the list answers it.
  Creating a fleet or a collector group answers its `Location`, and
  queuing a test run answers the run's (the path to poll).
- Releases publish the `telflo` CLI (`@telflo/cli`) and the MCP server
  (`@telflo/mcp`) to npm (`npm install -g @telflo/cli`, `npx -y
  @telflo/mcp`), through npm's trusted publishing, with provenance and no
  npm token: the tag's stage publishes the tarballs its stack smoke
  installed under the dist-tag `next`, and the finalize moves `latest` to
  them. A package keeps its own version; one npm holds with other bytes
  fails the tag's run (`docs/releasing.md`). The two tarballs and their
  record, `npm.txt`, are attached to the GitHub Release and listed in
  `SHA256SUMS`.
- Public API: the flows (`GET /flows`, `GET /flows/{slug}`) need no
  `X-Telflo-Org` with a personal token, as `/whoami` and `/orgs` don't; a
  header that is sent is still checked.

### Changed

- Public API: a configuration's reply is its own data:
  `{ id, name, description, organizationId, updatedAt, latestVersionNumber, latestPublishedVersionNumber }`.
  `versionNumber` and `publishedVersionNumber` are renamed
  `latestVersionNumber` and `latestPublishedVersionNumber`, and `yaml`,
  `distribution`, `collectorVersion` and `isPublished` are gone: a version
  holds the YAML and the collector (`GET …/versions/{n}`).
- Public API: `POST /configurations/{id}/versions` validates the YAML first,
  on the collector version the new version takes from the latest: an
  invalid one answers `422 configuration_invalid` with the validator's
  errors, saving nothing. `?validate=false` stores it as given, as before.
- Public API: publishing a version answers the version, not the
  configuration.
- Public API: `PUT …/validation-pipelines/{pipeline}` answers `201` when it
  creates the pipeline and `200` when the pipeline was there, with the same
  body. A client that accepts only `200` now sees `201` on a pipeline's
  first save.
- Public API: `POST /fleets/{id}/install` is now
  `POST /fleets/{id}/install-commands`, answering `201`. A Linux install's
  `arch`, `rootPath` and `systemd` are optional, defaulting to the install
  dialog's `amd64`, `/etc/otelcol` and a systemd service. The old path
  answers `404`.
- Public API: a request the schema refuses (`400 invalid_request`) names
  each issue's code from zod 4, the codes now listed in the OpenAPI
  document (`RequestValidationIssueCode`). Three are renamed:
  `invalid_string` is `invalid_format`, and `invalid_enum_value` and
  `invalid_literal` are `invalid_value`. A text's length limit counts code
  points, as the database's checks and the document's `maxLength` do: a
  character outside the Basic Multilingual Plane (an emoji, say) counts
  once, where it counted twice.
- The API, `@telflo/contracts` and the db package are on zod 4, and the
  API on `fastify-type-provider-zod` 7. The browser's validation details
  keep zod's issues, in zod 4's words.
- The `telflo` CLI (0.3.1) makes every request through `@telflo/client`,
  so it and the MCP server act alike. Its commands change with the API:
  - `config push` takes `--version <n>` (that draft's text replaced) or
    `--new` (the next version), one of them; `--label` goes with `--new`.
  - `test --save` needs `--version <n>`: the rules are saved only to a
    version named, never the latest by default. A run on a stored version
    says which one it tests.
  - `config rules <id>` is `config rules show <id>`, and `config rules
    save <id> --version <n> --spec <file>` saves a test spec's rules to a
    version without running them (`test --save` saves, then runs).
  - The CLI is one self-contained file: `commander` and `yaml` are bundled
    into `dist/index.js` with everything else, so its package declares no
    dependency and installs offline, and the file runs even copied out of
    its package. The MCP server's file runs alone too.
  - `telflo deploy` is replaced by `telflo group create --version <n>` (a
    new group) and `telflo group assign --group <id> --version <n>` (a
    group sent a published version), and `telflo fleet groups <id>` by
    `telflo group list --fleet <id>`. Both name the version, and `assign`
    the group: nothing is picked (`deploy` sent the published version to
    the group it found).
  - `config get --json` no longer holds the latest YAML (`config pull`
    gives it), `config list` has no collector column, and `config publish`
    names the configuration by its id.
  - A fleet install sends Linux's `--arch`, `--root-path` and
    `--no-systemd` only when given: the server's defaults are the same.
  - The limits it checked itself (a label's length, how many OTTL
    expressions one lint takes, and how long each is) are the API's: its
    refusal says so.
- Publishing a version that is already published succeeds, in the editor
  as on the public API: it answers the version as it was published, with
  nothing sent or written again. Before, the editor's Publish refused it
  with "Version N is already published." It still does when the version
  was published from a save the editor didn't show, and two publishes of
  one version at once now both succeed.

### Fixed

- The public API's OpenAPI document now matches what the API answers:
  - An X-Telflo-Org that isn't a UUID is 400 `organization_required`; one
    naming no organization the person can act in is 403
    `organization_access_denied` (the document said 400 for both).
  - A validation error's `componentPath` is the collector's `::` path
    (`exporters::otlp/2`), not `section.component`.
  - `GET /fleets` no longer lists a 404, nor `POST /fleets` a 422; the
    group routes list 422 `variables_undefined`, and the group `PATCH` 409
    `collector_group_is_default`.
  - Every route that takes a body lists its 415 `unsupported_media_type`
    (a body of another type than JSON, or of none).
  - A test run's `failed` is the run's own failure; a failed rule is
    `validation_failed`. Each rule's failure detail is described by kind,
    with its misses and matches, and an example of a failed rule.
  - A flow's slug can be changed by a product admin, and its description
    is plain text, not Markdown.
  - OTTL lint's escape example: `"\b"` parses (a backspace) and never
    matches; `"\d"` doesn't parse.
- The MCP server's `whoami` reports the organization it acts in: for a
  personal token, `TELFLO_ORG` or the stored login's (it said `null`);
  a service account's own, as before. `@telflo/mcp` 0.1.0, which had it
  wrong, was only ever staged, under npm's `next`.


## 0.2.6 - 2026-12-02

### Added

- The Compose install in one command: each release has an `install.sh`,
  so `curl -fsSL https://github.com/telflo/telflo/releases/latest/download/install.sh | sh`
  downloads the release's archive, checks it against `SHA256SUMS`, unpacks
  it, runs `setup.sh`, starts it and waits until every service is up;
  `--email` and `--organization` also make the first admin. `setup.sh`'s
  options are passed on. It refuses when Telflo is installed already
  (README, Quick start; docs/compose.md, Installing).

### Changed

- The README is short: what Telflo does, the one-command install as its
  Quick start (the steps by hand folded under it, their download in one
  command) and links. It no longer names the AI assistant or the MCP
  server. Its other sections moved into the docs: how it works,
  compatibility and what it doesn't do to
  [`docs/overview.md`](docs/overview.md); the settings to set and the
  defaults to [`docs/configuration.md`](docs/configuration.md); checking
  the download, connecting to the database and troubleshooting to
  [`docs/compose.md`](docs/compose.md); the docs index to
  [`docs/README.md`](docs/README.md).

### Removed

- The sales inquiry endpoint, `POST /api/v1/sales-inquiries`, with its
  settings `TELFLO_SALES_INQUIRY` and `TELFLO_SALES_INQUIRY_TO` and the Helm
  chart's `site.salesInquiry` and `api.salesInquiryTo`. The chart refuses
  values it doesn't know, so take these two out of a values file before
  upgrading.

### Fixed

- New configuration: once Create (or Enter) has created the configuration,
  the dialog stays on Creating…, with Create and Back disabled, until the
  editor opens. Before, it closed and offered Create again while it faded
  out, so a click or an Enter in that time created a second configuration,
  and the editor then moved to it.
- The builder's canvas connects a logs or a metrics pipeline into a
  `count` connector. Before, it refused with "Count requires traces input",
  though the collector's count connector counts spans, span events,
  metrics, data points and log records into metrics. A connector without
  fixed signals now shows its type under its name, not "traces → metrics".

## 0.2.5 - 2026-11-27

### Added

- Four more flows in the seeded library: Ship OTel data to Gigapipe, Ship
  OTel data to Loki, Ship OTel data to Kafka and Ship OTel data to S3, each
  on otelcol-contrib 0.159.0. A migration adds them to an installed
  database; a flow an admin already made with one of their slugs stays as
  it is. Until their environment variables are set, the collector check
  reports one error on each of the Kafka and S3 flows: the SASL
  `mechanism` must be one of the collector's names, and
  `s3_force_path_style` must be true or false.

### Changed

- The opamp-server is 0.3.2 (was 0.3.1), in the Helm chart, the Compose
  install and the development stack. Its `migrate` gives up a connection
  attempt that gets no answer, and retries for up to two minutes while
  the database can't be reached, instead of hanging. No schema or API
  change.

### Fixed

- Helm chart: on a first install, the opamp-server's pods wait for
  `telflo-postgres` to answer before they run their migrations
  (`wait-for-postgres`, from opamp-server 0.3.2's chart). Before, the
  migrations could start while Postgres was still creating its databases
  and fail, and a restarted `migrate` could hang until
  `helm install --wait` timed out.
- Helm chart: the wait runs the platform's own Postgres image
  (`opamp-server.postgres.image`, set to `postgres.image`), so a cluster
  pulls and mirrors one Postgres image. The chart refuses the two set
  differently, and refuses `opamp-server.externalDatabase.urlKeys`, which
  would skip the wait and the check that the opamp-server uses
  `telflo-postgres`.

## 0.2.4 - 2026-11-25

### Changed

- The opamp-server is 0.3.1 (was 0.3.0), in the Helm chart, the Compose
  install and the development stack: its Go dependencies updated
  (`golang.org/x/net` 0.63.0, with `x/crypto`, `x/sync`, `x/sys` and
  `x/text`). No schema or API change.

## 0.2.3 - 2026-11-25

### Security

- The collector validator and the collector tester refuse a configuration
  holding a `!!binary` value. PyYAML reads it as its base64 text, but the
  collector decodes it and expands the configuration provider references
  in what it decodes, so a `${file:…}` or `${http:…}` reference written
  that way got past the neutralization: the collector read the file or
  made the request, and quoted the result in its errors. Such a text is
  now answered `refused`, and no collector runs.
- An install's needed environment variables are read in linear time.
  The scan of a published version's YAML took time in the square of its
  length on a long run of `$`, or of `${env:A:-` with no closing `}`: a
  member's 256 KiB version held the API's event loop, for every
  organization, for up to minutes, each time its install dialog or a
  quick-deploy download was opened.
- The CSRF header is required on every state-changing request but the
  public API's (`/api/public/v1`, which takes a bearer token and no
  cookie), decided by the route the request matched. Before, a spelling of
  the `/api/v1/` prefix the router decodes (`/%61pi/v1/…`) skipped the
  check and still reached the cookie-authenticated route.
- The gateway reads a request line in linear time when it decides whether
  to redact the line's URL as the public API's. The pattern was
  unanchored, with two greedy runs, and backtracked in the cube of the
  line's length: one request of about 6,600 characters, with no
  credentials, held an nginx worker for 20 seconds. The same fix is in the
  Helm chart's gateway, the Compose install's and the development stack's.
- An email confirmation link carries its token in the fragment
  (`/verify-email#token=…`), as the password reset and the invitation
  links do, so it never reaches a server, its logs or a `Referer`. Before,
  it was in the query, and the gateway logged it in full. A link sent
  before still works, and the gateway now logs `/verify-email` without its
  query and redacts a `Referer` naming it.
- `telflo config pull` and `telflo flows pull` print stored YAML to a
  terminal without its control characters, as every other human output
  does. Another member's YAML holding an escape sequence (concealed text,
  a link, a clipboard write) could drive the reader's terminal. Piped or
  redirected output is still the YAML byte for byte.
- `telflo login`'s browser handoff: the CLI's local listener no longer
  stops after ten refused requests, and the approval page sends the token
  (or Cancel's answer) only after the listener proves, with an HMAC of a
  fresh challenge keyed by the login's secret state, that it is this
  login's. Before, another process on the machine could stop the listener
  with ten requests, bind its port, and receive the token. A CLI older
  than this page's check gets the token to paste instead.
- The container install command (the install dialog's "Container image
  — pull and run", `telflo fleet install --platform docker` and the
  public API's docker install) sets the fleet's token and the included
  organization variables before `docker run`
  (`OPAMP_TOKEN='…' NAME='…' docker run … -e OPAMP_TOKEN -e NAME …`), so
  their values are in `docker`'s environment, never its command line,
  which every user on the host can read while it runs.
- The supervisor-collector chart 0.2.0 (the platform's default): the
  Agent's ClusterRole grants `get` on `nodes/stats` and `nodes/pods`, no
  longer `nodes/proxy`. `nodes/proxy` reaches every kubelet path, exec into
  any pod included, and any member who can deploy to the Agent's group
  could have its collector send its token out. `kubeletstats` needs only
  `nodes/stats`, plus `nodes/pods` for `extra_metadata_labels` and the
  request and limit utilization metrics. A kubelet older than Kubernetes
  1.33 (or without fine-grained authorization) asks for `nodes/proxy` for
  those two instead: on such a cluster they answer 403 until the release
  sets `kubeletProxy: true`, which grants it again.
- The same chart's `checksum/collector-env` pod annotation hashes the
  `collectorEnv` values together with the fleet's token. It was the
  values' bare sha256, so anyone who could read pods but not Secrets could
  test guesses at a weak value offline. The pods still roll exactly when a
  value changes.
- Creating an API token asks for the current password, when the account
  has one: a personal token in Settings' Create API token dialog and on
  the page `telflo login` opens, before Approve; a service account's token
  in its Create API token dialog, the admin's password. Before, a
  signed-in session alone could make a write token that never expires, and
  the token outlived the session's sign-out and a password reset (a service
  account's, even the admin's removal). A wrong password is refused and
  audited, counts toward the sign-in's failure limit, and makes nothing.
  An account that signs in only with Google is asked nothing.
  A script that creates tokens through the API sends the password as
  `currentPassword` in the create's body.

## 0.2.2 - 2026-11-22

### Added

- `TELFLO_IMAGE_REGISTRY` for the Compose install: where its five Telflo
  images come from, `ghcr.io/telflo/telflo` when unset or empty. Set it in
  the install's `.env` to pull from a mirror
  ([`docs/compose.md`](docs/compose.md), "Where the images come from").
- CI on every pull request and every push to `main`: the secret scan, the
  static gates, the unit and integration suites, the browser tests
  (Chromium on a pull request, all three browsers on `main`), the three
  services' tests and the full stack. `ci` is the one check a merge needs.
- Three site switches, each `false` by default
  ([`docs/configuration.md`](docs/configuration.md), "The site"):
  `TELFLO_USER_FEEDBACK` (the sidebar's Contact us and Product admin ›
  User Feedback), `TELFLO_LEARNING` (the sidebar's Learning, `/library`,
  and Product admin › Library) and `TELFLO_USER_ADMIN` (Product admin ›
  Users). Off, each one's nav items are hidden, its pages are 404s and
  its API routes answer 404 `not_found`. Their tables stay in every
  install.

### Changed

- A release is published in two steps. The tag's run tests the images,
  the chart and the Compose archive as before, then publishes them to
  `ghcr.io/telflo/telflo-staging` with a draft GitHub Release. The
  Finalize workflow then copies the same bytes, by digest, to
  `ghcr.io/telflo/telflo` and publishes the Release, so a version can be
  tested end to end before it's public
  ([`docs/releasing.md`](docs/releasing.md)).
- Contact us, Learning and Product admin's User Feedback, Library and
  Users are no longer shown by default. To keep them, set
  `TELFLO_USER_FEEDBACK`, `TELFLO_LEARNING` and `TELFLO_USER_ADMIN` to
  `true` (the chart's `site.userFeedback`, `site.learning` and
  `site.userAdmin`).

## 0.2.1 - 2026-11-20

### Security

- The gateway runs nginx 1.30.7 (`nginx:1.30-alpine`, pinned by digest) in
  the Helm chart, the Compose install and the development stack, as do the
  development stack's two forwarders. Before, they ran 1.27.5, which no
  longer gets fixes. Its HTTP/2 vulnerabilities, CVE-2026-123633 and
  CVE-2026-123007, never applied: the gateway speaks only HTTP/1.1.
- The development stack's `docker-compose.yml` publishes Postgres, Mailpit
  and the gateway on `127.0.0.1` only. Before, they listened on every
  interface, and Postgres used its committed development password. The
  release's Compose install (`deploy/compose/`) never published the
  database.

### Added

- [`SECURITY.md`](SECURITY.md): how to report a vulnerability privately,
  through the repository's Security tab, and how to run Telflo safely.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): how to propose a change, run the
  checks and license your contribution.
- The README's "About this project" says how the code was written.
- A form for the Basic Auth extension (`basicauth`) in the visual editor,
  and a palette entry for it. It edits client mode (`client_auth`) or
  server mode (`htpasswd`), one per instance, and warns about missing
  credentials and settings the collector would refuse.
- Three more flows in the seeded library: Monitor Supabase, Ship OTel data
  to GreptimeDB and Ship OTel data to SereneDB, each on otelcol-contrib
  0.159.0. A migration adds them to an installed database; a flow an admin
  already made with one of their slugs stays as it is.

### Changed

- The README says what Telflo includes, that it has no collector limit,
  and that the AI assistant and MCP server offered at telflo.com aren't
  part of it.
- Comments, docs and script messages no longer cite private planning
  documents. The code is unchanged.

## 0.2.0

The first public release of Telflo.

### Changed

- Telflo is open source, under the Apache License 2.0 ([`LICENSE`](LICENSE),
  [`NOTICE`](NOTICE)), and its repository, images and Helm chart are
  public: an install needs no registry login and no pull Secret.
- The CLI (`telflo`) is Apache-2.0 too, and has no default server: name
  yours with `telflo login --server <url>` or `TELFLO_SERVER`. Without
  either, `telflo login` at a terminal asks for the server's URL; every
  other command stops with a usage error (exit 2) that says how to name
  one.

### Added

- A secret scan: `scripts/release/check-secrets.sh` runs gitleaks (pinned in
  `scripts/release/tools.lock`, sha256-checked) on every file the repository
  holds, as a static gate and in every release's first job.
  `.gitleaksignore` lists the findings reviewed as test fixtures or
  development-only values.
