<p align="center">
  <a href="https://telflo.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="telflo-core/apps/web/public/telflo-logo-full.svg">
      <img alt="Telflo" src="telflo-core/apps/web/public/telflo-logo-dark.svg" height="80">
    </picture>
  </a>
</p>

<h1 align="center">Telflo</h1>

<p align="center"><strong>Open-source OpenTelemetry fleet management</strong></p>

<p align="center">
  <a href="https://github.com/telflo/telflo/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/telflo/telflo"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache%202.0-blue"></a>
  <a href="https://github.com/telflo/telflo/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/telflo/telflo/actions/workflows/ci.yml/badge.svg?branch=main"></a>
</p>

[Telflo](https://telflo.com) OSS is a self-hosted web app designed to be used with the open source
[telflo/opamp-server](https://github.com/telflo/opamp-server/) to enable
the management of your OpenTelemetry Collectors and cut observability costs. Build
configs on a canvas or in YAML, test every change on sample data, and roll
it out to your whole fleet from one place.

<p align="center">
  <a href="https://docs.telflo.com">Docs</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/kubernetes.md">Kubernetes</a> ·
  <a href="https://github.com/telflo/telflo/issues/new">Bug reports</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="https://telflo.com">Website</a>
</p>

- **Visual config builder.** Build pipelines on a canvas or in YAML, kept
  in sync, with forms for each component's settings.
- **Real collector validation.** Every config is checked by the same
  OpenTelemetry Collector version it will run on, with each error shown in
  the editor.
- **Pipeline tests.** Run a config on sample telemetry in a sandbox and
  check the output with text, regex or OTTL rules, saved as test suites.
- **Fleet management.** Roll a published version out to a group of
  collectors, then see which are online, which drifted from their config,
  and their latest errors.
- **Versions.** Every config keeps its history. Roll back by deploying an
  earlier version.
- **Config templates.** Start from ready-made configs for Kubernetes, cost
  control, PII redaction, tail sampling and backend migrations.
- **Variables.** One config for many environments, with values filled in
  per collector.
- **Collector installs.** Ready-to-run installs for Docker, Linux and
  Kubernetes, from the browser.
- **API, CLI and MCP server.** A public API, the
  [`telflo` CLI](telflo-core/apps/cli/README.md) for scripts and CI, and
  an [MCP server](telflo-core/apps/mcp/README.md) for AI assistants.
- **Vendor agnostic.** Plain OpenTelemetry YAML for any backend the
  collector supports. Telemetry goes straight from your collectors to your
  backends, never through Telflo.

## Walk Throughs

- [Your First Collector in Telflo, on One Machine](docs/your_first_collector_single_instance/README.md):
  Telflo and a collector in Kubernetes (k3s) on the same machine, over plain
  `http`. The quickest way to try Telflo.
- [Deploy Telflo and a collector on different machines over https](docs/your_first_collector_multiple_instances/README.md): Telflo
  on one server and a collector in Kubernetes (k3s) on another, over `https`
  with your own certificate authority.

## Quick start

Run Telflo on your own machine. It needs Docker with Compose v2, at least
4 GB of memory and 10 GB of free disk. Put your own email address, your
team's name and the machine's IP address at the end.

```sh
curl -fsSL https://github.com/telflo/telflo/releases/latest/download/install.sh | sh -s -- --email you@example.com --organization "My team" --agent-url http://YOUR_IP:51234
```

`YOUR_IP` is the address your collectors use to reach Telflo (on Linux,
the first address `hostname -I` prints; on macOS, `ipconfig getifaddr en0`).
Use `localhost` only if every collector runs directly on this machine,
not in Docker or Kubernetes.

It downloads the latest release, checks it, starts Telflo and makes you
the first admin. Open the link it prints to set your password and sign
in, then choose **New configuration** and **Start from a flow** to build a
first config. Email lands in Mailpit at `http://127.0.0.1:8025`. To stop
Telflo and delete its data, run `docker compose down -v` in the
`telflo-compose-<version>` folder it made. The script's options, and how
to read it before it runs, are in [docs/compose.md](docs/compose.md#in-one-command).

<details>
<summary>Run the steps by hand instead</summary>

In zsh, run `setopt interactivecomments` first so the `#` lines paste
cleanly.

<!-- quick-start:begin -->

```sh
# Download the release and unpack it.
curl -fsSL https://github.com/telflo/telflo/releases/download/v0.2.10/telflo-compose-0.2.10.tar.gz | tar -xzf - && cd telflo-compose-0.2.10

# Write the settings and new secrets for this machine (YOUR_IP as above), with email kept in Mailpit.
./setup.sh --public-url http://localhost:8080 --agent-url http://YOUR_IP:51234 --mailpit

# Start Telflo. The first start downloads a few GB of images.
docker compose up -d

# List the services. Run it again until each shows healthy (Mailpit shows running).
docker compose ps

# Make the first admin with your own email, and print a link to set the password.
docker compose exec -T api telflo-admin bootstrap --email you@example.com --organization "My team"
```

Open the link it prints (it works once, within an hour), set a password
and sign in. Invitations and other email land in Mailpit at
`http://127.0.0.1:8025`.

When done, stop Telflo and delete everything it made.

```sh
# Stop and remove the containers and delete the data (add --rmi all to delete the images too).
docker compose down -v

# Delete the folder, with its settings and secrets.
cd .. && rm -rf telflo-compose-0.2.10
```

<!-- quick-start:end -->

</details>

## Run it for your team

- [Docker Compose on one machine](docs/compose.md), with TLS in front, a
  real mail relay, upgrades and backups
- [Kubernetes with the Helm chart](docs/kubernetes.md)
- [Every setting](docs/configuration.md)
- [How it works, what it runs on and what it doesn't do](docs/overview.md)

Telflo is before 1.0, so a minor release can still change a setting or
the install. Each release's notes say what changed and what to do.

### Hosted

Telflo also runs hosted. [Start free on telflo.com](https://telflo.com/register).

## CLI

The `telflo` CLI validates, tests, pushes and deploys collector
configurations from a terminal, a CI job or an AI coding agent. It needs
Node.js 22 or newer.

```sh
npm install -g @telflo/cli
telflo login --server https://telflo.example.com
```

`telflo --help` lists the commands, and `telflo <command> --help` lists a
command's options. The [CLI's README](telflo-core/apps/cli/README.md)
covers each one.

## MCP server

The Telflo MCP server gives an AI assistant, such as Claude Code or Claude
Desktop, tools to work with configurations, validation, pipeline tests and
fleets. It needs Node.js 22 or newer, and signs in with the CLI's login or
a token in the environment.

```sh
claude mcp add --scope user telflo -- npx -y @telflo/mcp
```

In Claude Code, `/mcp` shows the server and its tools. The
[MCP server's README](telflo-core/apps/mcp/README.md) lists each tool and
how to add the server to other assistants.

## About this project

Telflo was written by hand and with Claude. This repository is a
Claude-assisted port of telflo.com's code to a new architecture backed by
PostgreSQL. The hosted Telflo at telflo.com still runs the original code,
and moving it to this one is in progress.

## Contributing

Bugs and questions go to [issues](https://github.com/telflo/telflo/issues).
Report security problems privately, as [SECURITY.md](SECURITY.md)
describes. [CONTRIBUTING.md](CONTRIBUTING.md) explains how to propose a
change, and [docs/development.md](docs/development.md) how to work on it.

## License

[Apache 2.0](LICENSE)
