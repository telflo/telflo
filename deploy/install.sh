#!/bin/sh
# install.sh: the Compose install in one command, from a release.
#
#   curl -fsSL https://github.com/telflo/telflo/releases/latest/download/install.sh | sh -s -- --agent-url <url> [options]
#
# It does the README's Quick start, steps 1 to 5, on this machine: it
# downloads the release's Compose archive and SHA256SUMS, checks the archive
# against SHA256SUMS, unpacks it into a new folder (telflo-compose-<version>
# in the current folder, or --dir), runs setup.sh there, starts every
# service with `docker compose up -d`, and waits until each one is up (a
# healthcheck's healthy, a one-shot exited 0, any other running). With
# --email and --organization it then makes the first admin
# (telflo-admin bootstrap) and prints the set-password link.
#
# --agent-url is required: the address collectors use to reach this
# machine, such as http://192.168.1.20:51234 (http://localhost:51234 only
# when every collector is installed directly on this machine). Otherwise
# it's an install for trying Telflo: http://localhost:8080 for the
# browser, and Mailpit holding the email. setup.sh's options are passed on
# as they are, for anything else (docs/compose.md#installing):
#   --public-url <url> --agent-url <url> --http-port <port> --agent-port <port>
#   --bind <address> --agent-bind <address> --mailpit --mailpit-port <port> --smtp-host <host>
#   --smtp-port <port> --mail-from <address> --smtp-tls <mode>
#   --smtp-username <name> --smtp-password-file <file>
# Its own options:
#   --dir <folder>       where to unpack (new; default ./telflo-compose-<version>)
#   --version <x.y.z>    another release than the one this script is from
#   --from <url>         where the archive and SHA256SUMS are (https:// or file://;
#                        default the release's GitHub download address)
#   --email <address> --organization <name>
#                        make the first admin once it's up (both, or neither)
#
# It refuses, before anything is downloaded, when the folder exists, when a
# Compose project named telflo (or COMPOSE_PROJECT_NAME) already has
# containers or volumes (an install is there: docs/compose.md#upgrading),
# or when Docker, Compose v2, bash, curl, tar, gzip, openssl or a sha256
# tool is missing. A failure before the start removes the folder it made;
# after the start, the folder stays (its .env and secrets/ belong to the
# running services). It never prints a secret, but the bootstrap's
# set-password link, which is yours.
#
# The release writes its version into TELFLO_VERSION below
# (scripts/release/steps.sh release-files); this file as committed has none
# and needs --version. Exit 0 done, 1 failed, 2 usage. POSIX sh.
set -eu

TELFLO_VERSION=""

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
die() { printf 'install.sh: %s\n' "$*" >&2; exit 1; }
usage_error() {
  printf 'install.sh: %s\n' "$1" >&2
  printf 'usage: install.sh [--dir <folder>] [--version <x.y.z>] [--from <url>] [--email <address> --organization <name>] [setup.sh options]\n' >&2
  printf 'Every option: install.sh --help\n' >&2
  exit 2
}
help() {
  cat <<'EOF'
usage: install.sh [options]

Downloads a Telflo release's Compose install, checks it against SHA256SUMS,
unpacks it, writes its settings and secrets (setup.sh), starts it with
docker compose and waits until every service is up.

  --dir <folder>          where to unpack (new; default ./telflo-compose-<version>)
  --version <x.y.z>       another release than the one this script is from
  --from <url>            where the archive and SHA256SUMS are (https:// or file:///)
  --email <address> --organization <name>
                          make the first admin once it's up, and print its set-password link
  --agent-url <url>       required: the address collectors use to reach this machine,
                          such as http://192.168.1.20:51234 (localhost only when every
                          collector is installed directly on this machine)

setup.sh's options, passed on (default: --public-url http://localhost:8080 --mailpit):
  --public-url <url> --http-port <port> --agent-port <port> --bind <address>
  --agent-bind <address> --mailpit --mailpit-port <port> --smtp-host <host> --smtp-port <port>
  --mail-from <address> --smtp-tls starttls|implicit|none --smtp-username <name>
  --smtp-password-file <file>

Each one: https://github.com/telflo/telflo/blob/main/docs/compose.md#installing
EOF
}
# quote <value>: the value as one single-quoted word, for eval.
quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
version_ok() { printf '%s\n' "$1" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; }
port_ok() { printf '%s\n' "$1" | grep -Eq '^[1-9][0-9]{0,4}$' && [ "$1" -le 65535 ]; }
# port_busy <port>: something answers on 127.0.0.1:<port> (curl's 7 is "couldn't connect": free).
port_busy() {
  rc=0
  curl -q -s -o /dev/null --max-time 3 "http://127.0.0.1:$1/" </dev/null 2>/dev/null || rc=$?
  [ "$rc" -ne 7 ]
}
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -c1-64; else shasum -a 256 "$1" | cut -c1-64; fi
}

# The folder this run made, removed on a failure before the services start.
made_dir=""
work=""
started=no
cleanup() {
  status=$?
  [ -z "$work" ] || rm -rf "$work"
  if [ "$status" -ne 0 ] && [ -n "$made_dir" ] && [ "$started" = no ]; then
    rm -rf "$made_dir"
  fi
  exit "$status"
}

# service_problems <project>: a line for each service not up yet; nothing when every one is.
service_problems() {
  services=$(docker compose config --services 2>/dev/null </dev/null) || { say "docker compose config failed"; return 0; }
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$1" 2>/dev/null) || { say "docker ps failed"; return 0; }
  containers=""
  if [ -n "$ids" ]; then
    # shellcheck disable=SC2086
    containers=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.ExitCode}} {{.HostConfig.RestartPolicy.Name}}' $ids 2>/dev/null) ||
      { say "docker inspect failed"; return 0; }
  fi
  for service in $services; do
    line=$(printf '%s\n' "$containers" | awk -v s="$service" '$1 == s { print; exit }')
    if [ -z "$line" ]; then say "$service: no container"; continue; fi
    # shellcheck disable=SC2086
    set -- $line
    if [ "$3" != none ]; then
      [ "$2" = running ] && [ "$3" = healthy ] || say "$service: $2, $3"
    elif [ "$5" = no ]; then
      [ "$2" = exited ] && [ "$4" = 0 ] || say "$service: $2 (exit $4)"
    else
      [ "$2" = running ] || say "$service: $2"
    fi
  done
}

main() {
  version="$TELFLO_VERSION" dir="" from="" email="" organization=""
  public_url="" agent_url="" http_port=8080 agent_port=51234 mailpit_port=8025 mail="" bind=127.0.0.1 agent_bind=""
  setup_args=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -h | --help) help; exit 0 ;;
      --mailpit) mail=mailpit; setup_args="$setup_args --mailpit"; shift ;;
      --dir | --version | --from | --email | --organization | --public-url | --agent-url | --http-port | \
        --agent-port | --bind | --agent-bind | --mailpit-port | --smtp-host | --smtp-port | --mail-from | --smtp-tls | \
        --smtp-username | --smtp-password-file)
        [ "$#" -ge 2 ] && [ -n "$2" ] || usage_error "$1 needs a value"
        case "$1" in
          --dir) dir="$2" ;;
          --version) version="$2" ;;
          --from) from="$2" ;;
          --email) email="$2" ;;
          --organization) organization="$2" ;;
          *)
            value="$2"
            case "$1" in
              --public-url) public_url="$2" ;;
              --agent-url) agent_url="$2" ;;
              --http-port) http_port="$2" ;;
              --agent-port) agent_port="$2" ;;
              --mailpit-port) mailpit_port="$2" ;;
              --bind) bind="$2" ;;
              --agent-bind) agent_bind="$2" ;;
              --smtp-host) mail=smtp ;;
              # setup.sh runs in the install's folder: a relative path is the current folder's.
              --smtp-password-file) case "$2" in /*) ;; *) value="$(pwd)/$2" ;; esac ;;
            esac
            setup_args="$setup_args $1 $(quote "$value")" ;;
        esac
        shift 2 ;;
      *) usage_error "unknown option $1" ;;
    esac
  done

  # ---- The arguments.
  [ -n "$version" ] || usage_error "this copy of install.sh isn't a release's (it names no version): give --version <x.y.z>"
  version_ok "$version" || usage_error "--version must be a release version, x.y.z"
  port_ok "$http_port" || usage_error "--http-port must be a port number"
  port_ok "$agent_port" || usage_error "--agent-port must be a port number"
  port_ok "$mailpit_port" || usage_error "--mailpit-port must be a port number"
  if [ -n "$email" ] || [ -n "$organization" ]; then
    [ -n "$email" ] && [ -n "$organization" ] || usage_error "--email and --organization go together"
  fi
  [ -n "$public_url" ] || { public_url="http://localhost:$http_port"; setup_args="$setup_args --public-url $(quote "$public_url")"; }
  [ -n "$agent_url" ] ||
    usage_error "--agent-url is required: the address collectors use to reach this machine, such as http://192.168.1.20:$agent_port (find this machine's IP with 'hostname -I' on Linux, 'ipconfig getifaddr en0' on macOS). http://localhost:$agent_port reaches only collectors installed directly on this machine, never one in Docker or Kubernetes"
  case "$agent_url" in
    *YOUR_IP*) usage_error "replace YOUR_IP in --agent-url with this machine's IP address (find it with 'hostname -I' on Linux, 'ipconfig getifaddr en0' on macOS)" ;;
  esac
  # Where setup.sh publishes the agent endpoint: --agent-bind, else 0.0.0.0
  # for an http URL to another host than this machine's own, else --bind.
  if [ -z "$agent_bind" ]; then
    case "$agent_url" in
      https://* | http://localhost | http://localhost[:/]* | http://127.0.0.1 | http://127.0.0.1[:/]* | \
        http://\[::1\]* | http://host.docker.internal | http://host.docker.internal[:/]*) agent_bind="$bind" ;;
      *) agent_bind=0.0.0.0 ;;
    esac
  fi
  [ -n "$mail" ] || { mail=mailpit; setup_args="$setup_args --mailpit"; }
  [ -n "$from" ] || from="https://github.com/telflo/telflo/releases/download/v$version"
  case "$from" in
    https://* | file:///*) ;;
    *) usage_error "--from must be an https:// or file:/// address" ;;
  esac
  from="${from%/}"
  archive="telflo-compose-$version.tar.gz"
  [ -n "$dir" ] || dir="telflo-compose-$version"
  case "$dir" in -*) usage_error "--dir must not start with -" ;; esac
  project="${COMPOSE_PROJECT_NAME:-telflo}"

  # ---- What it needs, and nothing in the way.
  step "Checking this machine"
  for tool in bash curl tar gzip openssl awk sed docker; do
    command -v "$tool" >/dev/null 2>&1 || die "$tool isn't installed (or not on PATH)"
  done
  command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || die "neither sha256sum nor shasum is installed"
  docker info >/dev/null 2>&1 </dev/null ||
    die "can't reach Docker: is it running, and can this user run docker without sudo (on Linux, the docker group)?"
  docker compose version >/dev/null 2>&1 </dev/null || die "Docker Compose v2 (docker compose) isn't installed"
  [ ! -e "$dir" ] && [ ! -L "$dir" ] || die "$dir exists already: remove it, or give another --dir"
  parent=$(dirname "$dir")
  [ -d "$parent" ] || die "$parent isn't a folder"
  parent=$(cd "$parent" && pwd) || die "can't open $parent"
  if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$project" 2>/dev/null </dev/null)" ] ||
    [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$project" 2>/dev/null </dev/null)" ]; then
    die "the Compose project $project has containers or volumes already: Telflo is installed here. To upgrade it, see https://github.com/telflo/telflo/blob/main/docs/compose.md#upgrading"
  fi
  # The ports Compose will publish (on 127.0.0.1 or every address; another address isn't probed).
  case "$bind" in
    127.0.0.1 | 0.0.0.0)
      if port_busy "$http_port"; then die "port $http_port is in use on this machine: give --http-port <a free port>"; fi
      ;;
  esac
  case "$agent_bind" in
    127.0.0.1 | 0.0.0.0)
      if port_busy "$agent_port"; then die "port $agent_port is in use on this machine: give --agent-port <a free port>"; fi
      ;;
  esac
  if [ "$mail" = mailpit ] && port_busy "$mailpit_port"; then
    die "port $mailpit_port (Mailpit's inbox) is in use on this machine: give --mailpit-port <a free port>"
  fi
  say "Docker, Compose and the tools are there; $dir, the project $project and the ports are free."

  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # Beside the new folder: the move into place is a rename on one file system.
  work=$(mktemp -d "$parent/.telflo-install.XXXXXX") || die "couldn't make a temporary folder in $parent"

  # ---- Download and check.
  step "Downloading Telflo $version"
  curl -fsSL --retry 3 --proto '=https,file' -o "$work/$archive" "$from/$archive" </dev/null ||
    die "couldn't download $from/$archive"
  curl -fsSL --retry 3 --proto '=https,file' -o "$work/SHA256SUMS" "$from/SHA256SUMS" </dev/null ||
    die "couldn't download $from/SHA256SUMS"
  want=$(awk -v n="$archive" '$2 == n { print $1 }' "$work/SHA256SUMS")
  [ "$(printf '%s\n' "$want" | grep -c .)" = 1 ] || die "SHA256SUMS doesn't list $archive once"
  [ "$(sha256_of "$work/$archive")" = "$want" ] || die "$archive doesn't match SHA256SUMS: nothing unpacked"
  say "$archive: OK (SHA256SUMS)"

  # ---- Unpack.
  mkdir "$work/unpacked"
  tar -xzf "$work/$archive" -C "$work/unpacked" || die "couldn't unpack $archive"
  [ -f "$work/unpacked/telflo-compose-$version/compose.yaml" ] && [ -x "$work/unpacked/telflo-compose-$version/setup.sh" ] ||
    die "$archive doesn't hold telflo-compose-$version/compose.yaml and setup.sh"
  dir="$parent/$(basename "$dir")"
  mv "$work/unpacked/telflo-compose-$version" "$dir" || die "couldn't move the install into $dir"
  made_dir="$dir"
  cd "$dir"
  say "Unpacked into $dir"

  # ---- Settings and secrets.
  step "Writing the settings and the secrets (setup.sh)"
  eval "set -- $setup_args"
  ./setup.sh "$@" </dev/null || die "setup.sh refused (above); $dir removed"

  # ---- Start, and wait.
  step "Starting Telflo (the first start downloads the images, a few GB)"
  started=yes
  docker compose up -d </dev/null ||
    die "docker compose up failed. The install is in $dir: see 'docker compose ps' and 'docker compose logs' there"
  step "Waiting for every service to be up (a few minutes the first time)"
  polls=0
  while :; do
    problems=$(service_problems "$project")
    [ -n "$problems" ] || break
    if printf '%s\n' "$problems" | grep -Eq '\((exit [1-9][0-9]*)\)$|: (exited|dead)'; then
      printf '%s\n' "$problems" >&2
      die "a service stopped. See 'docker compose logs <service>' in $dir"
    fi
    polls=$((polls + 1))
    if [ "$polls" -ge 180 ]; then
      printf '%s\n' "$problems" >&2
      die "after 15 minutes, not every service is up. See 'docker compose ps' and 'docker compose logs' in $dir"
    fi
    sleep 5
  done
  say "Every service is up."

  # ---- The first admin.
  if [ -n "$email" ]; then
    step "Making the first admin, $email"
    docker compose exec -T api telflo-admin bootstrap --email "$email" --organization "$organization" </dev/null ||
      die "the bootstrap failed (above). Telflo is running in $dir; run the bootstrap there again once it's fixed"
  fi

  step "Telflo $version is running"
  say "  Telflo:   $public_url"
  say "  Agent:    $agent_url (what collectors connect to)"
  [ "$mail" != mailpit ] || say "  Mailpit:  http://127.0.0.1:$mailpit_port (the email Telflo sends)"
  say "  Folder:   $dir"
  say ""
  say "Its .env and secrets/ hold every secret of the install: back them up together."
  if [ -n "$email" ]; then
    say "Open the link above to set your password, then sign in. It works once, within 60 minutes."
  else
    say "Next, make the first admin, which prints a link to set the password:"
    say "  cd $(quote "$dir") && docker compose exec -T api telflo-admin bootstrap --email you@example.com --organization \"My team\""
  fi
  say "To stop it: cd $(quote "$dir") && docker compose down   (add -v to delete its data too)"
}

main "$@"
