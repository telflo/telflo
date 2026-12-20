#!/usr/bin/env bash
# The install-script smoke: the release's install.sh, run as the README's
# one-liner runs it (piped into sh), on the release's Compose archive, then
# the install checked from the outside.
#
#   scripts/smoke-install-script.sh --install <install.sh> --archive <telflo-compose-<version>.tar.gz>
#       --sums <SHA256SUMS> --work <dir> [--project <name>] [--http-port <p>] [--agent-port <p>] [--mailpit-port <p>]
#
# install.sh must be the release's (steps.sh release-files stamps
# TELFLO_VERSION with the archive's version). It's piped into `sh -s --`
# with --from file://<work>/release (a copy of --archive and --sums; curl
# reads it as it would the web), --dir <work>/run/telflo, the three ports,
# --agent-url http://localhost:<agent-port> (required; the loopback keeps
# the agent endpoint on 127.0.0.1), and --email and --organization of the
# run's own, so it makes the first
# admin; COMPOSE_PROJECT_NAME is --project (default smoke-install-script;
# never a project that isn't a throwaway), every other TELFLO_*, OPAMP_*,
# AWS_* and COMPOSE_* variable of the caller's unset. Its output goes to a
# 0600 file of <work>/secrets (it prints the set-password link), never to
# this script's output.
#
# Then: install.sh exited 0 and printed one set-password link, for
# http://localhost:<http-port>, and its fixed lines (the archive checked,
# every service up, where Telflo, the agent endpoint and Mailpit are);
# every service is up (a
# healthcheck's healthy, a one-shot exited 0, any other running); .env 0600
# and secrets/ 0700; the link's token sets the password (POST
# /api/v1/auth/password-resets) and the account signs in (GET
# /api/v1/auth/me names it and its organization). Then install.sh again,
# into a new folder: refused (exit 1, the project is installed) with the
# folder not made; and into the install's folder: refused (exit 1, it
# exists). Then `docker compose down -v` in the install's folder, and
# nothing of the project left (containers, volumes, networks by its label).
#
# What it needs: Docker with Compose, curl, jq, tar, gzip, openssl, and
# shasum or sha256sum; the five Telflo images
# ghcr.io/telflo/telflo/<name>:<version> already in the local engine (it
# never pulls one: it refuses). Every docker call runs with DOCKER_CONFIG
# the work folder's (no login) and refusing docker-credential-* stand-ins
# first on PATH; a call to one fails the run.
#
# Refusals (exit 2, before anything starts): usage; the project (one that
# is never a throwaway, or one with containers, volumes or networks
# already); the ports (a README default or a developer's stack's, in use,
# or the same twice); the work folder (relative, not empty, characters a
# URL can't hold, inside this tree); the archive's name or version; an
# install.sh that isn't stamped with the archive's version; a missing
# image. Exit 0 every step passed; 1 a step failed (the cleanup still
# runs). bash 3.2 compatible.
set -euo pipefail
set +x

PROGRAM=smoke-install-script
DEFAULT_PROJECT=smoke-install-script
RELEASE_REGISTRY=ghcr.io/telflo/telflo
PLATFORM_IMAGES="api web otelcol-validator otelcol-testing ottl-evaluator"

usage() {
  echo "usage: scripts/smoke-install-script.sh --install <install.sh> --archive <telflo-compose-<version>.tar.gz> --sums <SHA256SUMS>" >&2
  echo "           --work <dir> [--project <name>] [--http-port <p>] [--agent-port <p>] [--mailpit-port <p>]" >&2
}
refuse() { echo "$PROGRAM: refused: $*" >&2; exit 2; }
refuse_usage() { echo "$PROGRAM: $*" >&2; usage; exit 2; }

# ---- The arguments.
INSTALL_ARG="" ARCHIVE_ARG="" SUMS_ARG="" WORK="" PROJECT="" HTTP_PORT="" AGENT_PORT="" MAILPIT_PORT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --install | --archive | --sums | --work | --project | --http-port | --agent-port | --mailpit-port)
      [ $# -ge 2 ] && [ -n "$2" ] || refuse_usage "$1 needs a value"
      case "$2" in -*) refuse_usage "$1 needs a value, not an option" ;; esac
      case "$1" in
        --install) INSTALL_ARG=$2 ;;
        --archive) ARCHIVE_ARG=$2 ;;
        --sums) SUMS_ARG=$2 ;;
        --work) WORK=$2 ;;
        --project) PROJECT=$2 ;;
        --http-port) HTTP_PORT=$2 ;;
        --agent-port) AGENT_PORT=$2 ;;
        --mailpit-port) MAILPIT_PORT=$2 ;;
      esac
      shift 2
      ;;
    -h | --help) usage; exit 0 ;;
    *) refuse_usage "unknown argument ${1%%=*}" ;;
  esac
done
[ -n "$INSTALL_ARG" ] || refuse_usage "--install is required"
[ -n "$ARCHIVE_ARG" ] || refuse_usage "--archive is required"
[ -n "$SUMS_ARG" ] || refuse_usage "--sums is required"
[ -n "$WORK" ] || refuse_usage "--work is required"
PROJECT=${PROJECT:-$DEFAULT_PROJECT}
HTTP_PORT=${HTTP_PORT:-58290}
AGENT_PORT=${AGENT_PORT:-58291}
MAILPIT_PORT=${MAILPIT_PORT:-58292}

case "$PROJECT" in
  telflo | telflo-dev | telflo-platform)
    refuse "--project $PROJECT is never a throwaway project (the Compose install's, the development stack's or a developer's own running stack)" ;;
esac
[[ "$PROJECT" =~ ^[a-z0-9][a-z0-9_-]{0,40}$ ]] || refuse "--project must be lower-case letters, digits, '_' and '-' (at most 41)"
for port in "$HTTP_PORT" "$AGENT_PORT" "$MAILPIT_PORT"; do
  [[ "$port" =~ ^[1-9][0-9]{3,4}$ ]] && [ "$port" -le 65535 ] || refuse "a port must be a number from 1000 to 65535"
  case "$port" in
    8080 | 8025 | 51234 | 51235 | 50080 | 58025 | 51025 | 53000 | 55432)
      refuse "port $port is a README default, or one a developer's own development stack or dev servers use: name another" ;;
  esac
done
[ "$HTTP_PORT" != "$AGENT_PORT" ] && [ "$HTTP_PORT" != "$MAILPIT_PORT" ] && [ "$AGENT_PORT" != "$MAILPIT_PORT" ] ||
  refuse "--http-port, --agent-port and --mailpit-port must differ"

for tool in docker curl jq tar gzip openssl awk sed grep sh; do
  command -v "$tool" >/dev/null 2>&1 || refuse "$tool isn't on PATH"
done
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || refuse "neither sha256sum nor shasum is on PATH"

REPO=$(cd "$(dirname "$0")/.." && pwd -P)
# shellcheck source=scripts/release/version.sh
. "$REPO/scripts/release/version.sh"

# ---- The work folder: absolute, new or empty, outside this tree, plain characters (it goes into a file:// URL).
case "$WORK" in /*) ;; *) refuse "--work must be an absolute path" ;; esac
[[ "$WORK" =~ ^/[A-Za-z0-9._/-]+$ ]] || refuse "--work must be letters, digits, '.', '_', '-' and '/' only"
if [ -e "$WORK" ] || [ -L "$WORK" ]; then
  [ -d "$WORK" ] && [ ! -L "$WORK" ] || refuse "--work $WORK isn't a directory"
  [ -z "$(ls -A "$WORK")" ] || refuse "--work $WORK isn't empty: name a new or an empty folder"
else
  mkdir -p "$WORK" || refuse "couldn't make --work $WORK"
fi
WORK=$(cd "$WORK" && pwd -P)
[[ "$WORK" =~ ^/[A-Za-z0-9._/-]+$ ]] || refuse "--work resolves to a path with characters this script doesn't handle"
case "$WORK/" in "$REPO/"*) refuse "--work $WORK is inside this tree: the generated secrets never go in it" ;; esac
chmod 0700 "$WORK"

# ---- The release's files.
for path in "$INSTALL_ARG" "$ARCHIVE_ARG" "$SUMS_ARG"; do
  [ -f "$path" ] && [ ! -L "$path" ] || refuse "$path isn't a file"
done
ARCHIVE_NAME=$(basename "$ARCHIVE_ARG")
VERSION=${ARCHIVE_NAME#telflo-compose-}
VERSION=${VERSION%.tar.gz}
[ "$ARCHIVE_NAME" = "telflo-compose-$VERSION.tar.gz" ] && telflo_version_ok "$VERSION" ||
  refuse "--archive must be named telflo-compose-<version>.tar.gz with a release version (x.y.z)"
grep -qx "TELFLO_VERSION=\"$VERSION\"" "$INSTALL_ARG" ||
  refuse "--install isn't the release's install.sh: it doesn't name TELFLO_VERSION=\"$VERSION\" (steps.sh release-files stamps it)"

# ---- The run's folders, Docker's config and the credential helpers' stand-ins (before any docker call).
umask 077
SECRETS_DIR=$WORK/secrets
OUTPUTS=$WORK/outputs
LOGS=$WORK/logs
RUN_DIR=$WORK/run
RELEASE_DIR=$WORK/release
INSTALL=$RUN_DIR/telflo
mkdir -p "$SECRETS_DIR" "$OUTPUTS" "$LOGS" "$RUN_DIR" "$RELEASE_DIR" "$WORK/docker-config" "$WORK/bin" "$WORK/tmp"
cp "$ARCHIVE_ARG" "$RELEASE_DIR/$ARCHIVE_NAME"
cp "$SUMS_ARG" "$RELEASE_DIR/SHA256SUMS"
cp "$INSTALL_ARG" "$WORK/install.sh"
chmod 0644 "$RELEASE_DIR/$ARCHIVE_NAME" "$RELEASE_DIR/SHA256SUMS" "$WORK/install.sh"
printf '{"auths":{"telflo-smoke.invalid":{}}}\n' >"$WORK/docker-config/config.json"
export DOCKER_CONFIG="$WORK/docker-config"
HELPERS_LOG=$WORK/credential-helpers.log
: >"$HELPERS_LOG"
for helper in docker-credential-osxkeychain docker-credential-desktop docker-credential-ecr-login; do
  printf '#!/bin/sh\n# A refusing stand-in (smoke-install-script.sh): logs its name and first argument, never reads its input.\nprintf "%%s %%s\\n" "%s" "$1" >>"%s"\nexit 1\n' \
    "$helper" "$HELPERS_LOG" >"$WORK/bin/$helper"
  chmod 0700 "$WORK/bin/$helper"
done
export PATH="$WORK/bin:$PATH"
export TMPDIR="$WORK/tmp"

# ---- The engine: it answers, holds the release's images, and nothing of the project exists yet.
docker version --format '{{.Server.Version}}' >/dev/null 2>"$LOGS/preflight-docker.err" ||
  refuse "docker doesn't answer (its error: $LOGS/preflight-docker.err)"
for name in $PLATFORM_IMAGES; do
  docker image inspect --format '{{.Id}}' "$RELEASE_REGISTRY/$name:$VERSION" >/dev/null 2>&1 ||
    refuse "$RELEASE_REGISTRY/$name:$VERSION isn't in the local engine (load the release's images first: it never pulls)"
done
project_leftovers() {
  {
    docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | sed 's/^/container /'
    docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | sed 's/^/volume /'
    docker network ls -q --filter "label=com.docker.compose.project=$PROJECT" | sed 's/^/network /'
  } 2>>"$LOGS/docker.err"
}
[ -z "$(project_leftovers)" ] || refuse "the project $PROJECT has containers, volumes or networks already: name a new one"
for port in "$HTTP_PORT" "$AGENT_PORT" "$MAILPIT_PORT"; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
    refuse "port $port answers on 127.0.0.1 already: name a free one"
  fi
done

# ---- The environment install.sh runs in: the caller's Telflo, opamp-server, AWS and Compose settings gone.
for name in $(compgen -v); do
  case "$name" in TELFLO_* | OPAMP_* | AWS_* | COMPOSE_*) unset "$name" ;; esac
done
export COMPOSE_PROJECT_NAME="$PROJECT"
RUN_ID="$(date +%s)-$$"
ADMIN_EMAIL="smoke-install-$RUN_ID@example.com"
ORGANIZATION_NAME="Install smoke $RUN_ID"
GATEWAY_URL="http://localhost:$HTTP_PORT"
REPLY_BODY=$SECRETS_DIR/reply-body
JAR=$SECRETS_DIR/cookies

STARTED_AT=$SECONDS
STEP=0
STEP_TITLE=""
STEP_STARTED=$SECONDS
elapsed() { local seconds=$((SECONDS - STARTED_AT)); echo "$((seconds / 60)) min $((seconds % 60)) s"; }
step() {
  STEP=$((STEP + 1))
  STEP_TITLE=$*
  STEP_STARTED=$SECONDS
  echo "... $STEP. $* (at $(elapsed))"
}
pass() { echo "PASS $STEP. $* [$((SECONDS - STEP_STARTED)) s]"; }
fail() {
  echo "FAIL $STEP. ${STEP_TITLE:-preflight}: $* [$((SECONDS - STEP_STARTED)) s]" >&2
  exit 1
}
reply_json() { jq -r "$@" "$REPLY_BODY" 2>/dev/null || true; }
reply_code() { local code; code=$(reply_json '.error.code // empty'); echo "${code:-no error code}"; }

# ---- The cleanup, on every exit: the project (by Compose, else by its label), the run's folder and secrets/ removed;
# anything of the project left fails the run.
project_started=no
on_exit() {
  local code=$? left ids
  trap - EXIT
  set +e
  cd "$WORK" 2>/dev/null || cd /
  if [ "$project_started" = yes ] && [ -n "$(project_leftovers)" ]; then
    echo "     cleanup: the project $PROJECT is still there: docker compose down -v, then by its label"
    if [ -f "$INSTALL/.env" ]; then
      (cd "$INSTALL" && docker compose down -v --remove-orphans) >>"$LOGS/cleanup.log" 2>&1
    fi
    ids=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" 2>>"$LOGS/docker.err")
    # shellcheck disable=SC2086
    [ -z "$ids" ] || docker rm -f $ids >>"$LOGS/cleanup.log" 2>&1
    ids=$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" 2>>"$LOGS/docker.err")
    # shellcheck disable=SC2086
    [ -z "$ids" ] || docker volume rm $ids >>"$LOGS/cleanup.log" 2>&1
    ids=$(docker network ls -q --filter "label=com.docker.compose.project=$PROJECT" 2>>"$LOGS/docker.err")
    # shellcheck disable=SC2086
    [ -z "$ids" ] || docker network rm $ids >>"$LOGS/cleanup.log" 2>&1
  fi
  if [ "$project_started" = yes ]; then
    left=$(project_leftovers)
    if [ -n "$left" ]; then
      echo "FAIL cleanup: left of the project $PROJECT: $(printf '%s\n' "$left" | tr '\n' ';')" >&2
      code=1
    fi
  fi
  rm -rf "$RUN_DIR" "$SECRETS_DIR" 2>/dev/null
  if [ -e "$RUN_DIR" ] || [ -e "$SECRETS_DIR" ]; then
    echo "FAIL cleanup: couldn't remove $RUN_DIR or $SECRETS_DIR" >&2
    code=1
  fi
  if [ -s "$HELPERS_LOG" ]; then
    echo "FAIL cleanup: a docker credential helper was called ($(sort -u "$HELPERS_LOG" | tr '\n' ';'))" >&2
    code=1
  fi
  if [ "$code" = 0 ]; then
    echo "$PROGRAM: PASS, $STEP steps, in $(elapsed)"
  else
    echo "$PROGRAM: FAIL (exit $code) after $(elapsed): the work folder $WORK keeps the outputs and logs"
  fi
  exit "$code"
}
trap on_exit EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# run_install <output file> [install.sh options...]: install.sh piped into `sh -s --`, as the one-liner runs it,
# from the run's folder, with the release's address, the run's ports and its agent URL; its exit status into $install_status.
run_install() {
  local out=$1
  shift
  install_status=0
  (cd "$RUN_DIR" && umask 022 && sh -s -- --from "file://$RELEASE_DIR" --http-port "$HTTP_PORT" --agent-port "$AGENT_PORT" \
    --agent-url "http://localhost:$AGENT_PORT" --mailpit-port "$MAILPIT_PORT" "$@" <"$WORK/install.sh") >"$out" 2>&1 || install_status=$?
}

# =====================================================================================================================
step "install.sh $VERSION piped into sh: downloaded, checked, unpacked, set up, started, every service up, the first admin made"
project_started=yes
run_install "$SECRETS_DIR/install.out" --dir "$INSTALL" --email "$ADMIN_EMAIL" --organization "$ORGANIZATION_NAME"
grep -vE 'token=|reset-password' "$SECRETS_DIR/install.out" >"$OUTPUTS/install.filtered.out" || true
[ "$install_status" = 0 ] || fail "install.sh exited $install_status (its output, the link's lines left out: $OUTPUTS/install.filtered.out)"
for line in "$ARCHIVE_NAME: OK (SHA256SUMS)" "Unpacked into $INSTALL" "Every service is up." \
  "==> Telflo $VERSION is running" "  Telflo:   $GATEWAY_URL" "  Agent:    http://localhost:$AGENT_PORT (what collectors connect to)" "  Mailpit:  http://127.0.0.1:$MAILPIT_PORT (the email Telflo sends)" \
  "  Folder:   $INSTALL" "Created the account $ADMIN_EMAIL and made it the first product admin."; do
  grep -qxF -- "$line" "$OUTPUTS/install.filtered.out" || fail "its output has no line '$line' ($OUTPUTS/install.filtered.out)"
done
[ "$(grep -cE 'token=|reset-password' "$SECRETS_DIR/install.out" || true)" = 1 ] ||
  fail "it printed no set-password link, or more than one (not shown)"
link=$(grep -E 'token=|reset-password' "$SECRETS_DIR/install.out" | tr -d '\r')
[[ "$link" =~ ^https?://[^[:space:]#]+/reset-password#token=[A-Za-z0-9_-]+$ ]] || fail "its link line isn't a set-password link (not shown)"
[[ "$link" == "$GATEWAY_URL/reset-password#token="* ]] || fail "its link isn't the public URL's ($GATEWAY_URL/reset-password, not shown)"
printf '%s\n' "${link##*token=}" >"$SECRETS_DIR/set-password-token"
link=""
pass "exit 0; the archive checked, every service up, the account made and one set-password link printed (kept in secrets/, never shown)"

# =====================================================================================================================
step "every service up (healthy; one-shots exited 0; any other running); .env 0600, secrets/ 0700"
services=$(cd "$INSTALL" && docker compose config --services 2>>"$LOGS/docker.err") || fail "docker compose config --services failed"
ids=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" 2>>"$LOGS/docker.err")
[ -n "$ids" ] || fail "the project $PROJECT has no container"
# shellcheck disable=SC2086
containers=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.State.ExitCode}} {{.HostConfig.RestartPolicy.Name}}' $ids 2>>"$LOGS/docker.err") ||
  fail "docker inspect failed"
problems=""
for service in $services; do
  line=$(printf '%s\n' "$containers" | awk -v s="$service" '$1 == s')
  [ "$(printf '%s\n' "$line" | grep -c .)" = 1 ] || { problems="$problems $service: not one container;"; continue; }
  # shellcheck disable=SC2086
  set -- $line
  if [ "$3" != none ]; then
    [ "$2" = running ] && [ "$3" = healthy ] || problems="$problems $service: $2, $3;"
  elif [ "$5" = no ]; then
    [ "$2" = exited ] && [ "$4" = 0 ] || problems="$problems $service: $2 (exit $4);"
  else
    [ "$2" = running ] || problems="$problems $service: $2;"
  fi
done
[ -z "$problems" ] || fail "not every service is up:$problems"
printf '%s\n' "$services" | grep -qx mailpit || fail "Mailpit isn't one of the project's services (install.sh's default is --mailpit)"
mode_of() { if stat -c '%a' "$1" >/dev/null 2>&1; then stat -c '%a' "$1"; else stat -f '%Lp' "$1"; fi; }
[ "$(mode_of "$INSTALL/.env")" = 600 ] || fail ".env is mode $(mode_of "$INSTALL/.env"), not 600"
[ "$(mode_of "$INSTALL/secrets")" = 700 ] || fail "secrets/ is mode $(mode_of "$INSTALL/secrets"), not 700"
pass "$(printf '%s\n' "$services" | grep -c .) services up, Mailpit among them; .env 0600, secrets/ 0700"

# =====================================================================================================================
step "the link's token sets the password (POST /api/v1/auth/password-resets), and the account signs in, in its organization"
openssl rand -hex 16 | tr -d '\n' >"$SECRETS_DIR/password"
jq -Rs --rawfile p "$SECRETS_DIR/password" '{token: (. | rtrimstr("\n")), password: $p}' <"$SECRETS_DIR/set-password-token" >"$SECRETS_DIR/set-password.json"
status=$(curl -q -s -o "$REPLY_BODY" -w '%{http_code}' --max-time 30 -X POST "$GATEWAY_URL/api/v1/auth/password-resets" \
  -H 'content-type: application/json' -H 'X-Telflo-CSRF: 1' --data-binary "@$SECRETS_DIR/set-password.json" || true)
[ "$status" = 204 ] || fail "setting the password with install.sh's link answered $status ($(reply_code)), not 204"
jq -n --arg e "$ADMIN_EMAIL" --rawfile p "$SECRETS_DIR/password" '{email: $e, password: $p}' >"$SECRETS_DIR/sign-in.json"
status=$(curl -q -s -o "$REPLY_BODY" -w '%{http_code}' --max-time 30 -c "$JAR" -X POST "$GATEWAY_URL/api/v1/auth/sessions" \
  -H 'content-type: application/json' -H 'X-Telflo-CSRF: 1' --data-binary "@$SECRETS_DIR/sign-in.json" || true)
[ "$status" = 200 ] || fail "sign-in answered $status ($(reply_code))"
status=$(curl -q -s -o "$REPLY_BODY" -w '%{http_code}' --max-time 30 -b "$JAR" -H 'X-Telflo-CSRF: 1' "$GATEWAY_URL/api/v1/auth/me" || true)
[ "$status" = 200 ] || fail "/api/v1/auth/me answered $status ($(reply_code))"
[ "$(reply_json -c '[.user.email, .organization.name, .isProductAdmin]')" = "$(jq -cn --arg e "$ADMIN_EMAIL" --arg o "$ORGANIZATION_NAME" '[$e, $o, true]')" ] ||
  fail "/api/v1/auth/me doesn't name the account, its organization and the product admin"
pass "204, then signed in as $ADMIN_EMAIL, the product admin, in $ORGANIZATION_NAME"

# =====================================================================================================================
step "install.sh again: refused into a new folder (the project is installed) and into the install's folder (it exists)"
run_install "$OUTPUTS/again-new-folder.out" --dir "$RUN_DIR/second"
[ "$install_status" = 1 ] && grep -qF "Telflo is installed here" "$OUTPUTS/again-new-folder.out" ||
  fail "into a new folder it exited $install_status, not 1 naming the installed project ($OUTPUTS/again-new-folder.out)"
[ ! -e "$RUN_DIR/second" ] || fail "into a new folder, refused, it still made $RUN_DIR/second"
run_install "$OUTPUTS/again-same-folder.out" --dir "$INSTALL"
[ "$install_status" = 1 ] && grep -qF "exists already" "$OUTPUTS/again-same-folder.out" ||
  fail "into the install's folder it exited $install_status, not 1 saying it exists ($OUTPUTS/again-same-folder.out)"
[ -f "$INSTALL/.env" ] || fail "the install's .env is gone after the refused run"
pass "exit 1 both times, nothing made or removed"

# =====================================================================================================================
step "docker compose down -v in the install's folder: nothing of the project left"
(cd "$INSTALL" && docker compose down -v) >"$OUTPUTS/down.out" 2>&1 || fail "docker compose down -v failed ($OUTPUTS/down.out)"
left=$(project_leftovers)
[ -z "$left" ] || fail "left of the project $PROJECT: $(printf '%s\n' "$left" | tr '\n' ';')"
pass "no container, volume or network of $PROJECT left"
