# Telflo docs

How to use Telflo (building configs, testing them, fleets) is on
[docs.telflo.com](https://docs.telflo.com). This folder covers installing,
running and developing the open-source edition.

**Run it**

- [Quick start](../README.md#quick-start): Docker Compose on your machine, with Mailpit
- [compose.md](compose.md): the Compose install for real: TLS in front, a
  mail relay, upgrades, backups and troubleshooting
- [kubernetes.md](kubernetes.md) and the
  [chart's README](../charts/telflo/README.md): the Helm chart and every value

**Configure it**

- [configuration.md](configuration.md): every setting, the defaults, the
  first admin and the other admin commands
- `/api/public/v1/docs/` on your install: the public API's reference, for
  scripts and CI with API tokens

**Understand it**

- [overview.md](overview.md): how it works, what it runs on and what it
  doesn't do

**Develop it**

- [development.md](development.md): running it from source, the
  development stack, the tests and the repository's layout
- [conventions/](conventions/): naming, the API, testing, security
- [releasing.md](releasing.md): how a release is built, checked and
  published
- [CHANGELOG.md](../CHANGELOG.md): what each release changed
