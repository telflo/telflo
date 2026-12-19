#!/usr/bin/env bash
# deploy/install.sh's self-test, offline: a stand-in release (a Compose
# archive whose setup.sh records its arguments, and its SHA256SUMS) read
# through --from file://, and a stand-in docker on PATH that records its
# calls and answers as a running project would. The copy run is stamped as
# scripts/release/steps.sh release-files stamps the release's:
#   - unstamped, it needs --version (exit 2); usage errors exit 2 (an
#     unknown option, --email without --organization, a bad version or
#     port, an --from that isn't https:// or file:///, no --agent-url, an
#     --agent-url still holding YOUR_IP);
#   - by default (but the required --agent-url): the archive checked and
#     unpacked into ./telflo-compose-<version>, setup.sh given --agent-url
#     as given, --public-url http://localhost:8080 and --mailpit, docker
#     compose up -d, no bootstrap, the agent URL said; its temporary folder
#     removed;
#   - setup.sh's options passed on as they are (values with spaces and
#     quotes kept), the default public URL following --http-port, no
#     --mailpit with --smtp-host; --dir; --email and
#     --organization run the bootstrap with exactly those; a relative
#     --smtp-password-file made the current folder's (setup.sh runs in the
#     install's);
#   - piped into `sh -s --`, as the README's one-liner runs it;
#   - refused (exit 1) and nothing left: an archive that doesn't match
#     SHA256SUMS, an existing folder (left as it was), a project with
#     containers or volumes already, a port it publishes in use (a stand-in
#     curl answers the probes; Mailpit's only with --mailpit; the agent's
#     when it's published on 127.0.0.1 or 0.0.0.0: 0.0.0.0 for an http
#     agent URL to another host, else --bind's address), Docker
#     unreachable, setup.sh refusing (the folder removed, nothing started);
#   - a service that stops (exit 1): the folder kept, the project started.
# Each case runs under sh, and under dash too when it's installed.
#
# Run: scripts/release/install-script.test.sh
# Prints PASS/FAIL lines only; exit 1 when any case failed. bash 3.2
# compatible.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
INSTALL_SH="$REPO_DIR/deploy/install.sh"

tmp="$(mktemp -d "${TMPDIR:-/tmp}/install-script-test.XXXXXX")" || exit 2
if [ -z "$tmp" ] || [ ! -d "$tmp" ]; then echo "self-test: no temporary directory" >&2; exit 2; fi
trap 'rm -rf "$tmp"' EXIT

passed=0
failed=0
run_case() { # <name> <command...>
  local name="$1"; shift
  if "$@"; then
    echo "PASS - $name"; passed=$((passed + 1))
  else
    echo "FAIL - $name"; failed=$((failed + 1))
  fi
}
sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -c1-64; else shasum -a 256 "$1" | cut -c1-64; fi; }

V=9.8.7
# The stand-in release: telflo-compose-$V/{compose.yaml,setup.sh}, and SHA256SUMS.
rel="$tmp/release"
mkdir -p "$rel" "$tmp/src/telflo-compose-$V"
printf 'name: telflo\nservices: {}\n' >"$tmp/src/telflo-compose-$V/compose.yaml"
cat >"$tmp/src/telflo-compose-$V/setup.sh" <<'EOF'
#!/usr/bin/env bash
# The stand-in setup.sh: its arguments, one per line, into $FAKE_LOG/setup.args.
printf '%s\n' "$@" >"$FAKE_LOG/setup.args"
[ "${FAKE_SETUP_EXIT:-0}" = 0 ] || { echo "setup: refused" >&2; exit "$FAKE_SETUP_EXIT"; }
printf 'TELFLO_X=1\n' >.env
EOF
chmod 0755 "$tmp/src/telflo-compose-$V/setup.sh"
(cd "$tmp/src" && tar -czf "$rel/telflo-compose-$V.tar.gz" "telflo-compose-$V") || { echo "self-test: no archive" >&2; exit 2; }
printf '%s  telflo-compose-%s.tar.gz\n' "$(sha "$rel/telflo-compose-$V.tar.gz")" "$V" >"$rel/SHA256SUMS"
# A second release whose archive doesn't match its SHA256SUMS.
bad="$tmp/bad-release"
mkdir -p "$bad" && cp "$rel/telflo-compose-$V.tar.gz" "$bad/" && printf '%064d  telflo-compose-%s.tar.gz\n' 0 "$V" >"$bad/SHA256SUMS"

# The stamped copy, as release-files writes it: the one TELFLO_VERSION="" line given the version.
stamped="$tmp/install.sh"
sed "s/^TELFLO_VERSION=\"\"\$/TELFLO_VERSION=\"$V\"/" "$INSTALL_SH" >"$stamped"
[ "$(grep -c "^TELFLO_VERSION=\"$V\"\$" "$stamped")" = 1 ] || { echo "self-test: deploy/install.sh has no single TELFLO_VERSION=\"\" line" >&2; exit 2; }

# The stand-in docker: every call into $FAKE_LOG/docker.log; `compose up` marks the project started.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FAKE_LOG/docker.log"
case "$1" in
  info) [ -z "${FAKE_NO_DOCKER:-}" ] || exit 1 ;;
  ps) if [ -f "$FAKE_LOG/up" ] || [ -n "${FAKE_EXISTING:-}" ]; then printf 'c1\nc2\nc3\n'; fi ;;
  volume) [ -z "${FAKE_EXISTING:-}" ] || echo vol1 ;;
  inspect)
    echo "api running healthy 0 unless-stopped"
    echo "migrate exited none ${FAKE_MIGRATE_EXIT:-0} no"
    echo "mailpit running none 0 unless-stopped" ;;
  compose)
    shift
    case "$1" in
      version) echo "Docker Compose version v2.30.0" ;;
      config) printf 'api\nmigrate\nmailpit\n' ;;
      up) : >"$FAKE_LOG/up" ;;
      exec) shift; printf '%s\n' "$@" >"$FAKE_LOG/exec.args"; echo "Open this link within 60 minutes to set the password (it works once):"; echo "http://localhost:8080/reset-password#token=x" ;;
    esac ;;
esac
exit 0
EOF
chmod 0755 "$tmp/bin/docker"

# The stand-in curl: a probe of http://127.0.0.1:<port>/ answers as a busy port (0) when FAKE_BUSY_PORTS names
# it, else as a free one (7, couldn't connect); every other call is the real curl's.
REAL_CURL="$(command -v curl)"
cat >"$tmp/bin/curl" <<EOF
#!/usr/bin/env bash
for a in "\$@"; do
  case "\$a" in
    http://127.0.0.1:*/)
      p="\${a#http://127.0.0.1:}"; p="\${p%/}"
      case " \${FAKE_BUSY_PORTS:-} " in *" \$p "*) exit 0 ;; *) exit 7 ;; esac ;;
  esac
done
exec "$REAL_CURL" "\$@"
EOF
chmod 0755 "$tmp/bin/curl"

AGENT_URL=http://192.168.1.20:51234
shells="sh"
if command -v dash >/dev/null 2>&1; then shells="sh dash"; fi

n=0
# fresh: a new case folder ($c, the current folder of the run) and log folder.
fresh() { n=$((n + 1)); c="$tmp/case$n"; mkdir -p "$c/cwd" "$c/log"; }
# inst <shell> [args...]: the stamped copy run in $c/cwd; output in $c/out, status in $c/rc.
inst() {
  local shell="$1"; shift
  (cd "$c/cwd" && env PATH="$tmp/bin:$PATH" FAKE_LOG="$c/log" "$shell" "$stamped" "$@") >"$c/out" 2>&1
  echo $? >"$c/rc"
}
rc_is() { [ "$(cat "$c/rc")" = "$1" ]; }
said() { grep -qF -- "$1" "$c/out"; }
setup_args_are() { printf '%s\n' "$@" | cmp -s - "$c/log/setup.args"; }
no_work_left() { local f; for f in "$c/cwd"/.telflo-install.*; do [ ! -e "$f" ] || return 1; done; }
nothing_made() { [ -z "$(ls -A "$c/cwd")" ] && [ ! -e "$c/log/setup.args" ] && [ ! -e "$c/log/up" ]; }

for shell in $shells; do
  unstamped() {
    fresh; (cd "$c/cwd" && env PATH="$tmp/bin:$PATH" FAKE_LOG="$c/log" "$shell" "$INSTALL_SH" --from "file://$rel") >"$c/out" 2>&1
    echo $? >"$c/rc"
    rc_is 2 && said "give --version" && nothing_made
  }
  run_case "$shell: unstamped, it needs --version (exit 2, nothing done)" unstamped

  usage_errors() {
    local args
    for args in "--nope" "--email a@example.com" "--version 1.2" "--http-port 0" "--from http://example.com" "--dir"; do
      fresh
      # shellcheck disable=SC2086
      inst "$shell" $args
      rc_is 2 && nothing_made || return 1
    done
  }
  run_case "$shell: usage errors exit 2 before anything is done" usage_errors

  agent_url_required() {
    fresh; inst "$shell" --from "file://$rel"
    rc_is 2 && said "--agent-url is required" && said "hostname -I" && nothing_made || return 1
    fresh; inst "$shell" --from "file://$rel" --agent-url http://YOUR_IP:51234
    rc_is 2 && said "replace YOUR_IP in --agent-url" && nothing_made
  }
  run_case "$shell: no --agent-url, or YOUR_IP left in it: exit 2 before anything is done" agent_url_required

  defaults() {
    fresh; inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    local d="$c/cwd/telflo-compose-$V"
    rc_is 0 && [ -f "$d/compose.yaml" ] && [ -f "$d/.env" ] &&
      setup_args_are --agent-url "$AGENT_URL" --public-url http://localhost:8080 --mailpit &&
      grep -qx 'compose up -d' "$c/log/docker.log" && [ ! -e "$c/log/exec.args" ] &&
      said "telflo-compose-$V.tar.gz: OK" && said "Telflo:   http://localhost:8080" && said "Mailpit:  http://127.0.0.1:8025" &&
      said "Agent:    $AGENT_URL" &&
      said "telflo-admin bootstrap --email you@example.com" && no_work_left
  }
  run_case "$shell: by default, checked, unpacked into ./telflo-compose-$V, setup.sh for localhost with Mailpit and the agent URL, started (exit 0)" defaults

  passed_on() {
    fresh; printf 'x\n' >"$c/relay-password"
    inst "$shell" --from "file://$rel/" --dir "$c/cwd/my install" --http-port 9090 --agent-port 9091 --bind 0.0.0.0 \
      --agent-url http://192.168.1.20:9091 \
      --smtp-host smtp.example.com --smtp-port 587 --mail-from "Telflo <it's@example.com>" --smtp-tls starttls \
      --smtp-username relay --smtp-password-file "$c/relay-password" --email admin@example.com --organization "Jo's team"
    rc_is 0 && [ -f "$c/cwd/my install/compose.yaml" ] &&
      setup_args_are --http-port 9090 --agent-port 9091 --bind 0.0.0.0 --agent-url http://192.168.1.20:9091 \
        --smtp-host smtp.example.com --smtp-port 587 \
        --mail-from "Telflo <it's@example.com>" --smtp-tls starttls --smtp-username relay --smtp-password-file "$c/relay-password" \
        --public-url http://localhost:9090 &&
      printf '%s\n' -T api telflo-admin bootstrap --email admin@example.com --organization "Jo's team" | cmp -s - "$c/log/exec.args" &&
      said "reset-password#token=" && ! said "Mailpit:" && no_work_left
  }
  run_case "$shell: setup.sh's options passed on as given, the public URL from its port, a relay (no --mailpit), --dir, the bootstrap (exit 0)" passed_on

  relative_password_file() {
    fresh; printf 'x\n' >"$c/cwd/relay-password"
    inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL" --smtp-host smtp.example.com --smtp-port 587 --mail-from t@example.com \
      --smtp-username relay --smtp-password-file relay-password
    rc_is 0 && grep -qxF "$(cd "$c/cwd" && pwd)/relay-password" "$c/log/setup.args"
  }
  run_case "$shell: a relative --smtp-password-file reaches setup.sh as the current folder's (exit 0)" relative_password_file

  piped() {
    fresh
    (cd "$c/cwd" && env PATH="$tmp/bin:$PATH" FAKE_LOG="$c/log" "$shell" -s -- --from "file://$rel" --public-url http://127.0.0.1:8080 --agent-url "$AGENT_URL" <"$stamped") >"$c/out" 2>&1
    echo $? >"$c/rc"
    rc_is 0 && [ -f "$c/cwd/telflo-compose-$V/.env" ] &&
      setup_args_are --public-url http://127.0.0.1:8080 --agent-url "$AGENT_URL" --mailpit
  }
  run_case "$shell: piped into '$shell -s --', as the one-liner runs it (exit 0)" piped

  mismatch() {
    fresh; inst "$shell" --from "file://$bad" --agent-url "$AGENT_URL"
    rc_is 1 && said "doesn't match SHA256SUMS" && nothing_made
  }
  run_case "$shell: an archive that doesn't match SHA256SUMS: refused, nothing unpacked or started (exit 1)" mismatch

  existing_dir() {
    fresh; mkdir "$c/cwd/telflo-compose-$V" && printf 'mine\n' >"$c/cwd/telflo-compose-$V/keep"
    inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    rc_is 1 && said "exists already" && [ "$(cat "$c/cwd/telflo-compose-$V/keep")" = mine ] &&
      [ "$(ls -A "$c/cwd/telflo-compose-$V")" = keep ] && [ ! -e "$c/log/setup.args" ] && no_work_left
  }
  run_case "$shell: an existing folder: refused, left as it was (exit 1)" existing_dir

  existing_project() {
    fresh; FAKE_EXISTING=1 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    rc_is 1 && said "Telflo is installed here" && said "docs/compose.md#upgrading" && nothing_made
  }
  run_case "$shell: a project with containers or volumes already: refused, nothing made (exit 1)" existing_project

  busy_ports() {
    fresh; FAKE_BUSY_PORTS=8025 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    rc_is 1 && said "port 8025 (Mailpit's inbox) is in use" && said "--mailpit-port" && nothing_made || return 1
    fresh; FAKE_BUSY_PORTS=8080 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    rc_is 1 && said "port 8080 is in use" && said "--http-port" && nothing_made || return 1
    fresh; FAKE_BUSY_PORTS=9091 inst "$shell" --from "file://$rel" --agent-url http://192.168.1.20:9091 --agent-port 9091
    rc_is 1 && said "port 9091 is in use" && nothing_made || return 1
    # The agent endpoint on --bind's other address (a loopback agent URL): not probed.
    fresh; FAKE_BUSY_PORTS=51234 inst "$shell" --from "file://$rel" --agent-url http://localhost:51234 --bind 10.0.0.7
    rc_is 0 || return 1
    # The same --bind with an http agent URL to another host: published on 0.0.0.0, so probed.
    fresh; FAKE_BUSY_PORTS=51234 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL" --bind 10.0.0.7
    rc_is 1 && said "port 51234 is in use" && nothing_made || return 1
    # With a relay there's no Mailpit: its port isn't asked about.
    fresh; FAKE_BUSY_PORTS=8025 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL" --smtp-host smtp.example.com --smtp-port 587 --mail-from t@example.com --smtp-tls none
    rc_is 0
  }
  run_case "$shell: a port in use (the gateway's, the agent's, Mailpit's): refused before downloading, naming the option (exit 1)" busy_ports

  no_docker() {
    fresh; FAKE_NO_DOCKER=1 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    rc_is 1 && said "can't reach Docker" && nothing_made
  }
  run_case "$shell: Docker unreachable: refused (exit 1)" no_docker

  setup_refuses() {
    fresh; FAKE_SETUP_EXIT=1 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    rc_is 1 && said "setup.sh refused" && [ -z "$(ls -A "$c/cwd")" ] && [ ! -e "$c/log/up" ]
  }
  run_case "$shell: setup.sh refusing: the folder removed, nothing started (exit 1)" setup_refuses

  service_stops() {
    fresh; FAKE_MIGRATE_EXIT=1 inst "$shell" --from "file://$rel" --agent-url "$AGENT_URL"
    rc_is 1 && said "migrate: exited (exit 1)" && said "a service stopped" &&
      [ -f "$c/cwd/telflo-compose-$V/.env" ] && [ -e "$c/log/up" ] && no_work_left
  }
  run_case "$shell: a service that stops: exit 1, the started install's folder kept" service_stops
done

echo "install-script self-test: $passed passed, $failed failed"
[ "$failed" -eq 0 ]
