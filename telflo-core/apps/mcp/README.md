# telflo-mcp

The Telflo MCP server: Telflo's configurations, validation, pipeline tests
and fleets as tools for an AI assistant such as Claude Code or Claude
Desktop. It talks to a Telflo server's public API
(`<server>/api/public/v1`) with your login, as the `telflo` CLI does.

## Requirements

- Node.js 22 or newer.
- A Telflo server, and an account on it. Its tools that change something
  need a server of 0.2.8 or newer, and answer `server_too_old` against an
  older one, nothing sent.
- A login: the `telflo` CLI's (`telflo login`), or a token in the
  environment (below).

## Install

An assistant can run it with `npx`, which fetches `@telflo/mcp` from npm
the first time:

```bash
npx -y @telflo/mcp --version
```

Or install it once, so it starts without a download:

```bash
npm install -g @telflo/mcp
telflo-mcp --version
```

It has no dependencies to download: everything it runs is in its
`dist/index.js`. Each version on npm carries a provenance attestation
naming the commit and the GitHub Actions run that published it.

## Add it to an assistant

The server runs over stdio: the assistant starts it and talks to it on
its standard input and output.

Claude Code, for every project:

```bash
claude mcp add --scope user telflo -- npx -y @telflo/mcp
```

Claude Desktop: add it to `claude_desktop_config.json` (Settings ›
Developer › Edit Config), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "telflo": { "command": "npx", "args": ["-y", "@telflo/mcp"] }
  }
}
```

Installed with `npm install -g`, the command is `telflo-mcp` instead (with
its full path for Claude Desktop, which may not see your shell's PATH).

## Sign in

The server uses the first login it finds, when it starts:

1. `TELFLO_TOKEN` with `TELFLO_SERVER` (required with it: there is no
   default server), and `TELFLO_ORG` for a personal token, as the CLI
   reads them. A service account's token acts in its own organization.
2. Else the CLI's stored login (`telflo login`; `telflo org use <id>`
   picks its organization).

Give the environment to the assistant's entry, for example
`claude mcp add telflo -e TELFLO_SERVER=https://telflo.example.com -e TELFLO_TOKEN=... -- …`,
or `"env"` beside `"command"` in Claude Desktop's file. A read token can
read, validate and lint, but not save, publish, assign or run a test: give
it one when the assistant shouldn't make changes.

With no usable login the server still starts, and every tool answers what
to fix. After `telflo login`, or when a token expires or is revoked (a
401), restart the server (in Claude Code, `/mcp`).

## Tools

| Tool | What it does |
|---|---|
| `whoami` | The server, and the token it acts with |
| `list_organizations` | The organizations the token can act in |
| `list_flows`, `get_flow` | Telflo's prebuilt configurations to start from |
| `list_configurations`, `get_configuration` | The configurations, and one with its versions |
| `get_configuration_version` | A version's YAML and the collector it is pinned to |
| `get_validation_rules` | The validation pipelines saved on a version |
| `create_configuration` | A new configuration from a YAML |
| `push_configuration_version` | Save a YAML as a draft's new text or the next version, validated first |
| `publish_configuration_version` | Publish a version |
| `validate_configuration` | Validate a YAML on a real collector |
| `lint_ottl` | Parse-check OTTL expressions |
| `run_test`, `get_test_run` | Run a pipeline test spec, and read a run |
| `list_fleets`, `create_fleet` | The fleets, and a new one |
| `list_groups`, `create_group`, `assign_version` | A fleet's collector groups, and what each serves |

No tool returns a collector's install command: it holds the fleet's
credentials, so it comes from `telflo fleet install`, in your terminal.

## Security

- The server writes nothing but the protocol on stdout, and nothing on
  stderr: no log, no request, no reply.
- A token goes only to the server it was entered for, over `https://`
  (plain `http://` only for this machine), with no redirect followed: the
  CLI's rules (its README, "Servers and security").
- What a tool returns lands in the assistant's context and its
  transcript. Configuration text and test output do; tokens never do.

## Support

Questions and bugs go to the project's
[GitHub issues](https://github.com/telflo/telflo/issues).

## License

The Apache License 2.0, as the rest of the repository: its `LICENSE` and
`NOTICE` files. The server is provided "as is", without warranty of any
kind; sections 7 and 8 of the license say so in full. The packages
bundled into `dist/index.js` are listed, with their licenses, in
`dist/THIRD-PARTY-NOTICES.txt`.
