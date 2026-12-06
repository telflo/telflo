# Telflo overview

What Telflo is made of, what it runs on, and what it does not do.

- [How it works](#how-it-works)
- [Compatibility](#compatibility)
- [What it doesn't do](#what-it-doesnt-do)

## How it works

Browsers reach one origin, the gateway. Collectors reach one other port,
the opamp-server's agent endpoint. Everything else is internal.

```text
 browsers ──▶ gateway (nginx) ──┬──▶ web app
                                └──▶ API ──┬──▶ PostgreSQL: telflo
                                           ├──▶ opamp-server's management API ──▶ PostgreSQL: telflo_opamp_server
                                           ├──▶ collector validator
                                           ├──▶ collector tester  (a sandbox: reaches nothing)
                                           └──▶ OTTL evaluator    (a sandbox: reaches nothing)

 collectors (OpAMP Supervisor) ──▶ opamp-server's agent endpoint
```

| Component | What it does | Image |
|---|---|---|
| Gateway | nginx: the one origin browsers reach, sending `/api/` to the API and every page to the web app | `nginx:1.30-alpine`, pinned by digest |
| Web app | the pages, served by their own Node server | `ghcr.io/telflo/telflo/web` |
| API | the API for interfacing with Telflo's standard functionality | `ghcr.io/telflo/telflo/api` |
| PostgreSQL | two databases, `telflo_platform` and `telflo_opamp_server`, each with its own roles; neither side's roles can open the other's | `postgres:18`, pinned by digest |
| opamp-server | the OpAMP server collectors poll; the API manages it through its management API ([its own repository](https://github.com/telflo/opamp-server)) | `ghcr.io/telflo/opamp-server`, pinned by digest |
| Collector validator | checks a configuration with the collector version it's pinned to | `ghcr.io/telflo/telflo/otelcol-validator` |
| Collector tester | runs test runs: the pinned collector in a locked-down sandbox, fed the run's input | `ghcr.io/telflo/telflo/otelcol-testing` |
| OTTL evaluator | checks test runs' rules (text, regex and OTTL) | `ghcr.io/telflo/telflo/ottl-evaluator` |

The Telflo images share one version, the release's. Each collector runs
under the upstream OpenTelemetry Supervisor, which Telflo's installs set
up; Telflo's own collector image (`ghcr.io/telflo/telflo/collector`)
bundles both.

## Compatibility

| | Works with | Tested with |
|---|---|---|
| Docker, for the Compose install | Docker Engine 20.10 or later, with Compose 2.6 or later | Docker Desktop on macOS, Compose 2.6.0 |
| Kubernetes, for the Helm chart | 1.25 or later | kind (Kubernetes 1.35), minikube |
| Helm | 3 or later | |
| PostgreSQL | 18, run by the install itself (the Compose file's and the chart's) | 18.7 |
| OpenTelemetry Collector | `otelcol-contrib` 0.159.0 to 0.162.0, run by the OpAMP Supervisor | 0.162.0 |
| Images | `linux/amd64` and `linux/arm64`, non-root | |
| Browsers | current Chrome, Firefox and Safari | Chromium, Firefox and WebKit |

## What it doesn't do

- **No TLS of its own.** The gateway and the agent endpoint serve plain
  http; put your TLS proxy or load balancer in front
  ([compose.md](compose.md#tls-in-front), [kubernetes.md](kubernetes.md)).
- **No single sign-on beyond Google.** Accounts sign in with a password,
  or with Google once you configure a client. No SAML or other OIDC
  provider is offered.
- **No telemetry storage.** Telflo manages your collectors'
  configurations; your telemetry goes from the collectors to your own
  backends, never through Telflo.
- **No automatic backups.** Back up the database and the file store
  yourself ([compose.md](compose.md#backups) shows how), and before
  every upgrade: migrations run on start, and going back means a restore.
- **One machine with Compose.** For replicas and spreading the parts over
  machines, use the Helm chart.
- **No offline bundle.** The images come from GHCR and Docker Hub. A
  mirror works through the image settings, but no air-gapped package is
  part of the open source.
- **The CLI and the MCP server aren't on npm yet.** Each installs from
  its package file ([the CLI's README](../telflo-core/apps/cli/README.md),
  [the MCP server's](../telflo-core/apps/mcp/README.md)).
