#!/usr/bin/env bash
# npm.sh: the release's npm steps (docs/releasing.md) for the CLI (@telflo/cli,
# telflo-core/apps/cli) and the MCP server (@telflo/mcp, telflo-core/apps/mcp).
# The tag's run packs both tarballs once, checks each against the registry
# before anything is staged, installs them in the stack smoke, and its publish
# job publishes those same files with the dist-tag next; the finalize then moves
# latest to those versions. npm never takes a version twice, even after an
# unpublish, so a version already on the registry is never published again:
# its tarball is compared by npm's integrity (sha512) instead.
#
#   npm.sh pack --out <dir>
#       npm pack -w @telflo/cli -w @telflo/mcp in telflo-core (npm ci done there;
#       each prepack builds dist/), with a temporary HOME, npm config and cache,
#       into <dir>: telflo-cli-<v>.tgz and telflo-mcp-<v>.tgz, each <v> its
#       workspace's package.json version, each manifest that name and version
#       with no "private"; refuses either file existing. Prints the two paths
#   npm.sh check --release <dir> [--registry <url>]
#       <dir>'s two tarballs against the registry (a read, no login): absent,
#       to be published; published with this tarball's integrity, skipped (an
#       unchanged package needs no new version); published with another
#       integrity, exit 1: that package's version must be bumped. A registry
#       that can't tell fails the step
#   npm.sh record --release <dir> --out <file>
#       the stage's npm record from <dir>'s two tarballs, read from nothing
#       else: `<name> <version> <integrity>`, the CLI's line then the MCP
#       server's; <file> must not exist (never overwritten)
#   npm.sh publish --release <dir> --out <file> [--registry <url>]
#       a GitHub Actions job only (telflo/telflo's, holding an OIDC token:
#       id-token: write) with no npm token or npm_config_* set: `check`, then
#       each absent tarball published as it is, `npm publish <tgz> --tag next
#       --access public`, by tools.sh's npm (tools.lock's, unpacked into a
#       temporary folder, with a temporary HOME, npm config and cache: npm's
#       trusted publishing, which generates the provenance); then each version
#       read back until the registry answers it (10 minutes at most): the
#       tarball's integrity, and a SLSA provenance attestation; then `record`
#       into <file>. A re-run skips
#       what is published with the same bytes and refuses other bytes
#   npm.sh latest --record <file> [--registry <url>]
#       a GitHub Actions job only, likewise (the finalize's): each line's
#       version must be on the registry with the record's integrity and a
#       provenance attestation; then latest moves to it, `npm dist-tag add
#       <name>@<version> latest` (tools.sh's npm, trusted publishing), unless
#       it is there already, or latest is a higher version (a patch of an
#       older line keeps the newest line latest); then read back until
#       latest is that version. next is left where it is
#   npm.sh spent --commit <sha> [--registry <url>]
#       the owner's, read only (steps.sh abandon-stage calls it): each
#       package's version at <sha> (its package.json there) asked of the
#       registry: absent, nothing spent; its latest, a release shipped it
#       already; otherwise it was never released: the `npm deprecate` command
#       a maintainer runs with their own npm login, once the fix gives that
#       package a new version, is printed (never run here); a package the fix
#       doesn't change is reused as it is by the next stage (same bytes)
#
# --registry: https://registry.npmjs.org/ (the default) or a loopback
# http://127.0.0.1:<port>/ (the self-test's). Exit 0 done; 1 failed; 2 usage
# or refused. Needs curl, jq, openssl, tar and node. bash 3.2 compatible.
# Self-test: scripts/release/npm.test.sh.
set -euo pipefail

ROOT="$(CDPATH='' cd -- "$(dirname -- "$0")/../.." >/dev/null && pwd)"
for v in $(env | sed -n 's/^\(GIT_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
# shellcheck source=scripts/release/version.sh
. "$ROOT/scripts/release/version.sh"

PROGRAM=npm
TOOLS="$ROOT/scripts/release/tools.sh"
REGISTRY_DEFAULT="https://registry.npmjs.org/"
# The packages, in the record's order: name, workspace folder, tarball prefix.
PACKAGES="@telflo/cli:telflo-core/apps/cli:telflo-cli @telflo/mcp:telflo-core/apps/mcp:telflo-mcp"
INTEGRITY_RE='^sha512-[A-Za-z0-9+/]{86}==$'
PROVENANCE_TYPE="https://slsa.dev/provenance/v1"
# The read-back: the registry usually answers a new version or dist-tag within seconds, but
# its package document can lag by minutes (a new package's did, 2026-12-09); 120 tries 5
# seconds apart, 10 minutes, well inside the jobs' timeouts.
READ_TRIES=120
READ_PAUSE=5
# TELFLO_NPM_READ_PAUSE (0-9) is the self-test's, for a quick read-back of two tries; with CI
# set it is refused.
case "${CI:-}" in
  "" | false | 0)
    if [ -n "${TELFLO_NPM_READ_PAUSE:-}" ]; then
      [[ "$TELFLO_NPM_READ_PAUSE" =~ ^[0-9]$ ]] || { echo "npm: refused: TELFLO_NPM_READ_PAUSE must be 0-9" >&2; exit 2; }
      READ_TRIES=2
      READ_PAUSE=$TELFLO_NPM_READ_PAUSE
    fi ;;
  *) [ -z "${TELFLO_NPM_READ_PAUSE+set}" ] || { echo "npm: refused: TELFLO_NPM_READ_PAUSE is the self-test's, never with CI set" >&2; exit 2; } ;;
esac

usage() {
  sed -n 's/^#   npm\.sh /usage: scripts\/release\/npm.sh /p' "$0" >&2
  exit 2
}
refuse() { echo "$PROGRAM: refused: $1" >&2; exit 2; }
fail() { echo "$PROGRAM: $1" >&2; exit 1; }
note() { echo "$PROGRAM: $1" >&2; }

tmp="$(mktemp -d "${TMPDIR:-/tmp}/release-npm.XXXXXX")" || fail "no temporary directory"
[ -n "$tmp" ] && [ -d "$tmp" ] || fail "no temporary directory"
trap 'rm -rf "$tmp"' EXIT

registry="$REGISTRY_DEFAULT"
registry_arg() { # <value>
  case "$1" in
    "$REGISTRY_DEFAULT") ;;
    http://127.0.0.1:*/ | http://localhost:*/)
      [[ "$1" =~ ^http://(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}/$ ]] || refuse "--registry must be $REGISTRY_DEFAULT or http://127.0.0.1:<port>/" ;;
    *) refuse "--registry must be $REGISTRY_DEFAULT or a loopback http://127.0.0.1:<port>/" ;;
  esac
  registry="$1"
}

integrity_of() { printf 'sha512-%s' "$(openssl dgst -sha512 -binary "$1" | openssl base64 -A)"; }
# version_newer <a> <b>: exit 0 when <a> is a higher x.y.z version than <b>.
version_newer() {
  local a b i
  IFS=. read -r -a a <<<"$1"
  IFS=. read -r -a b <<<"$2"
  for i in 0 1 2; do
    if [ "${a[$i]}" -gt "${b[$i]}" ]; then return 0; fi
    if [ "${a[$i]}" -lt "${b[$i]}" ]; then return 1; fi
  done
  return 1
}

# tarballs <dir>: sets TGZ_<n> (n = 0, 1) to <dir>'s one tarball of each package, refusing
# a folder holding none or more than one.
tarballs() {
  local dir="$1" spec prefix found n=0
  [ -n "$dir" ] && [ -d "$dir" ] || refuse "--release must be an existing folder"
  for spec in $PACKAGES; do
    prefix="${spec##*:}"
    found="$(cd "$dir" && ls "$prefix"-*.tgz 2>/dev/null || true)"
    [ "$(printf '%s' "$found" | grep -c '')" -eq 1 ] || fail "$dir must hold exactly one $prefix-<version>.tgz (npm.sh pack's)"
    eval "TGZ_$n=\"\$dir/\$found\""
    n=$((n + 1))
  done
}

# manifest <tgz> <name> <prefix>: sets M_VERSION, once the tarball's package.json is <name>,
# has no "private", and its version is the file name's.
manifest() {
  local tgz="$1" name="$2" prefix="$3" file version
  file="$(basename "$tgz")"
  version="${file#"$prefix"-}"
  version="${version%.tgz}"
  telflo_version_ok "$version" || fail "$file isn't $prefix-<x.y.z>.tgz"
  tar -xzOf "$tgz" package/package.json >"$tmp/manifest.json" 2>/dev/null || fail "$file holds no package/package.json"
  jq -e --arg n "$name" --arg v "$version" '.name == $n and .version == $v and (has("private") | not)' "$tmp/manifest.json" >/dev/null 2>&1 \
    || fail "$file's package.json isn't $name $version without \"private\""
  M_VERSION="$version"
}

# packument <name>: the registry's document of <name> into $tmp/packument.json; returns 0, 3
# when the package doesn't exist (404), 1 when the registry didn't answer.
packument() {
  local encoded="${1/\//%2f}" code
  code="$(curl -sS --proto '=https,http' --max-time 60 --retry 2 -H 'Accept: application/json' -H 'Cache-Control: no-cache' \
    -o "$tmp/packument.json" -w '%{http_code}' "$registry$encoded" 2>"$tmp/curl.err")" || return 1
  case "$code" in
    200) jq -e 'type == "object"' "$tmp/packument.json" >/dev/null 2>&1 || return 1 ;;
    404) return 3 ;;
    *) return 1 ;;
  esac
}

# state <name> <version> <integrity>: prints absent, same or other (the version on the registry
# with another integrity), or error.
state() {
  local status=0 got
  packument "$1" || status=$?
  case "$status" in
    0) ;;
    3) echo absent; return 0 ;;
    *) echo error; return 0 ;;
  esac
  got="$(jq -r --arg v "$2" '.versions[$v].dist.integrity // empty' "$tmp/packument.json" 2>/dev/null)" || { echo error; return 0; }
  if [ -z "$got" ]; then
    if jq -e --arg v "$2" '.versions | type == "object" and (has($v) | not)' "$tmp/packument.json" >/dev/null 2>&1; then echo absent; else echo error; fi
  elif [ "$got" = "$3" ]; then echo same
  else echo other
  fi
}

# check_all <dir>: every package's state into $tmp/states (`<n> <name> <version> <integrity>
# <state>`), failing on other or error.
check_all() {
  tarballs "$1"
  local spec name prefix n=0 tgz integrity st problems=0
  : >"$tmp/states"
  for spec in $PACKAGES; do
    name="${spec%%:*}"; prefix="${spec##*:}"
    eval "tgz=\"\$TGZ_$n\""
    manifest "$tgz" "$name" "$prefix"
    integrity="$(integrity_of "$tgz")"
    st="$(state "$name" "$M_VERSION" "$integrity")"
    case "$st" in
      absent) note "$name@$M_VERSION isn't on the registry: to be published" ;;
      same) note "$name@$M_VERSION is on the registry with this tarball's bytes ($integrity): skipped" ;;
      other) echo "$PROGRAM: $name@$M_VERSION is on the registry with other bytes: a version is never published twice; bump $name's version (its package.json) and tag again" >&2
        problems=$((problems + 1)) ;;
      *) echo "$PROGRAM: the registry ($registry) didn't answer for $name: can't tell whether $M_VERSION is published" >&2
        problems=$((problems + 1)) ;;
    esac
    printf '%s %s %s %s %s\n' "$n" "$name" "$M_VERSION" "$integrity" "$st" >>"$tmp/states"
    n=$((n + 1))
  done
  [ "$problems" -eq 0 ] || fail "$problems package(s) can't be published: nothing staged"
}

# record_ok <file>: the npm record's shape: the two packages, in order, each a version and an
# integrity.
record_ok() {
  local file="$1" spec name i=0 line
  [ -f "$file" ] && [ ! -L "$file" ] && [ "$(grep -c '' "$file")" -eq 2 ] || return 1
  for spec in $PACKAGES; do
    name="${spec%%:*}"
    i=$((i + 1))
    line="$(sed -n "${i}p" "$file")"
    set -f; set -- $line; set +f
    [ "$#" -eq 3 ] && [ "$1" = "$name" ] && telflo_version_ok "$2" && [[ "$3" =~ $INTEGRITY_RE ]] || return 1
  done
}

write_record() { # <dir> <file>
  local dir="$1" file="$2" spec name prefix n=0 tgz
  [ -n "$file" ] && [ -d "$(dirname -- "$file")" ] || refuse "--out must be a file in an existing folder"
  [ ! -e "$file" ] || fail "$file exists already: never overwritten"
  tarballs "$dir"
  : >"$tmp/record"
  for spec in $PACKAGES; do
    name="${spec%%:*}"; prefix="${spec##*:}"
    eval "tgz=\"\$TGZ_$n\""
    manifest "$tgz" "$name" "$prefix"
    printf '%s %s %s\n' "$name" "$M_VERSION" "$(integrity_of "$tgz")" >>"$tmp/record"
    n=$((n + 1))
  done
  record_ok "$tmp/record" || fail "the record came out malformed"
  cp "$tmp/record" "$file.partial" && mv "$file.partial" "$file" || fail "can't write $file"
  note "the npm record: $file"
}

# The publishing steps: a GitHub Actions job of telflo/telflo holding an OIDC token, and no npm
# token or npm setting from the environment.
publishing_env() { # <step>
  [ "${GITHUB_ACTIONS:-}" = true ] || refuse "$1 runs in a GitHub Actions job only (the release workflows)"
  [ "${GITHUB_REPOSITORY:-}" = telflo/telflo ] || refuse "$1 publishes telflo/telflo's packages only"
  [ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] && [ -n "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ] \
    || refuse "$1 needs the job's OIDC token (permissions: id-token: write): npm's trusted publishing, no npm token"
  local set_names
  set_names="$(env | grep -Eo '^(NODE_AUTH_TOKEN|NPM_TOKEN|[Nn][Pp][Mm]_[Cc][Oo][Nn][Ff][Ii][Gg]_[A-Za-z0-9_]*)=' | tr -d '=' | tr '\n' ' ' || true)"
  [ -z "$set_names" ] || refuse "$1: ${set_names% } set: no npm token or setting reaches npm (trusted publishing only)"
}

# npm_cli: unpacks tools.sh's checked npm (tools.lock's) into $tmp/npm and sets NPM_CLI, its
# bin/npm-cli.js, once its version is the lock's.
npm_cli() {
  local packed want got
  packed="$("${BASH:-bash}" "$TOOLS" path npm)" || fail "npm isn't fetched and checked (scripts/release/tools.sh fetch npm)"
  want="$(awk '$1 == "tool" && $2 == "npm" { print $3; exit }' "${TELFLO_TOOLS_LOCK:-$ROOT/scripts/release/tools.lock}")"
  mkdir -p "$tmp/npm"
  tar -xzf "$packed" -C "$tmp/npm" 2>/dev/null || fail "tools.sh's npm isn't a readable tarball"
  NPM_CLI="$tmp/npm/package/bin/npm-cli.js"
  [ -f "$NPM_CLI" ] || fail "tools.sh's npm has no package/bin/npm-cli.js"
  got="$(jq -r .version "$tmp/npm/package/package.json" 2>/dev/null || true)"
  [ -n "$want" ] && [ "$got" = "$want" ] || fail "tools.sh's npm is ${got:-unknown}, not tools.lock's ${want:-version}"
  mkdir -p "$tmp/home" "$tmp/cache" "$tmp/run"
  : >"$tmp/npmrc"
  : >"$tmp/npmrc-global"
}
# npm_run <args...>: tools.sh's npm, from an empty folder, with this run's HOME, config and cache.
npm_run() {
  (cd "$tmp/run" && HOME="$tmp/home" npm_config_userconfig="$tmp/npmrc" npm_config_globalconfig="$tmp/npmrc-global" \
    npm_config_cache="$tmp/cache" npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false \
    node "$NPM_CLI" "$@" --registry "$registry")
}

# read_back <name> <version> <integrity> [<dist-tag>]: waits until the registry answers the
# version with that integrity and a provenance attestation (and, given, the dist-tag on it).
read_back() {
  local try=1 status got kind tag
  while :; do
    status=0
    packument "$1" || status=$?
    if [ "$status" -eq 0 ]; then
      got="$(jq -r --arg v "$2" '.versions[$v].dist.integrity // empty' "$tmp/packument.json" 2>/dev/null || true)"
      kind="$(jq -r --arg v "$2" '.versions[$v].dist.attestations.provenance.predicateType // empty' "$tmp/packument.json" 2>/dev/null || true)"
      tag="$(jq -r --arg t "${4:-}" '."dist-tags"[$t] // empty' "$tmp/packument.json" 2>/dev/null || true)"
      if [ -n "$got" ] && [ "$got" != "$3" ]; then fail "$1@$2 on the registry has the integrity $got, not $3"; fi
      if [ "$got" = "$3" ] && [ "$kind" = "$PROVENANCE_TYPE" ] && { [ -z "${4:-}" ] || [ "$tag" = "$2" ]; }; then return 0; fi
    fi
    [ "$try" -lt "$READ_TRIES" ] || break
    try=$((try + 1))
    sleep "$READ_PAUSE"
  done
  if [ "${got:-}" = "$3" ] && [ "${kind:-}" != "$PROVENANCE_TYPE" ]; then
    fail "$1@$2 is on the registry with no provenance attestation (${kind:-none})"
  fi
  fail "the registry didn't answer $1@$2${4:+ as $4} with $3 after $READ_TRIES tries"
}

# ---- pack ------------------------------------------------------------------------------------
pack() {
  local out=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --out) [ $# -ge 2 ] || refuse "--out needs a folder"; out="$2"; shift 2 ;;
      *) refuse "pack takes --out <dir>" ;;
    esac
  done
  [ -n "$out" ] && [ -d "$out" ] || refuse "--out must be an existing folder"
  out="$(CDPATH='' cd -- "$out" >/dev/null && pwd)"
  [ -d "$ROOT/telflo-core/node_modules" ] || fail "telflo-core has no node_modules: npm ci there first"
  local spec name folder prefix version file
  for spec in $PACKAGES; do
    folder="${spec#*:}"; folder="${folder%%:*}"; prefix="${spec##*:}"
    version="$(jq -r .version "$ROOT/$folder/package.json")"
    telflo_version_ok "$version" || fail "$folder/package.json's version isn't x.y.z"
    [ ! -e "$out/$prefix-$version.tgz" ] || fail "$out/$prefix-$version.tgz exists already: never overwritten"
  done
  mkdir -p "$tmp/home" "$tmp/cache" "$tmp/pack"
  : >"$tmp/npmrc"
  : >"$tmp/npmrc-global"
  (cd "$ROOT/telflo-core" && HOME="$tmp/home" npm_config_userconfig="$tmp/npmrc" npm_config_globalconfig="$tmp/npmrc-global" \
    npm_config_cache="$tmp/cache" npm_config_update_notifier=false npm_config_fund=false npm_config_audit=false \
    npm pack -w @telflo/cli -w @telflo/mcp --pack-destination "$tmp/pack" >"$tmp/pack.log" 2>&1) \
    || { tail -n 20 "$tmp/pack.log" >&2; fail "npm pack failed"; }
  for spec in $PACKAGES; do
    name="${spec%%:*}"; folder="${spec#*:}"; folder="${folder%%:*}"; prefix="${spec##*:}"
    version="$(jq -r .version "$ROOT/$folder/package.json")"
    file="$tmp/pack/$prefix-$version.tgz"
    [ -f "$file" ] || fail "npm pack wrote no $prefix-$version.tgz"
    manifest "$file" "$name" "$prefix"
  done
  for spec in $PACKAGES; do
    folder="${spec#*:}"; folder="${folder%%:*}"; prefix="${spec##*:}"
    version="$(jq -r .version "$ROOT/$folder/package.json")"
    mv "$tmp/pack/$prefix-$version.tgz" "$out/$prefix-$version.tgz" || fail "can't move $prefix-$version.tgz into $out"
    note "packed $out/$prefix-$version.tgz ($(integrity_of "$out/$prefix-$version.tgz"))"
    printf '%s\n' "$out/$prefix-$version.tgz"
  done
}

# ---- check -----------------------------------------------------------------------------------
check() {
  local release=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --release) [ $# -ge 2 ] || refuse "--release needs a folder"; release="$2"; shift 2 ;;
      --registry) [ $# -ge 2 ] || refuse "--registry needs a value"; registry_arg "$2"; shift 2 ;;
      *) refuse "check takes --release <dir> [--registry <url>]" ;;
    esac
  done
  [ -n "$release" ] || refuse "check needs --release <dir>"
  check_all "$release"
  note "both packages can be staged"
}

# ---- record ----------------------------------------------------------------------------------
record() {
  local release="" file=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --release) [ $# -ge 2 ] || refuse "--release needs a folder"; release="$2"; shift 2 ;;
      --out) [ $# -ge 2 ] || refuse "--out needs a file"; file="$2"; shift 2 ;;
      *) refuse "record takes --release <dir> --out <file>" ;;
    esac
  done
  [ -n "$release" ] && [ -n "$file" ] || refuse "record needs --release <dir> --out <file>"
  write_record "$release" "$file"
  printf '%s\n' "$file"
}

# ---- publish ---------------------------------------------------------------------------------
publish() {
  local release="" file=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --release) [ $# -ge 2 ] || refuse "--release needs a folder"; release="$2"; shift 2 ;;
      --out) [ $# -ge 2 ] || refuse "--out needs a file"; file="$2"; shift 2 ;;
      --registry) [ $# -ge 2 ] || refuse "--registry needs a value"; registry_arg "$2"; shift 2 ;;
      *) refuse "publish takes --release <dir> --out <file> [--registry <url>]" ;;
    esac
  done
  [ -n "$release" ] && [ -n "$file" ] || refuse "publish needs --release <dir> --out <file>"
  [ -d "$(dirname -- "$file")" ] || refuse "--out must be a file in an existing folder"
  [ ! -e "$file" ] || fail "$file exists already: never overwritten"
  publishing_env publish
  check_all "$release"
  npm_cli
  local n name version integrity st tgz
  while read -r n name version integrity st; do
    [ "$st" = absent ] || continue
    eval "tgz=\"\$TGZ_$n\""
    note "publishing $name@$version with the dist-tag next (trusted publishing)"
    npm_run publish "$tgz" --tag next --access public </dev/null >"$tmp/publish.log" 2>&1 \
      || { tail -n 20 "$tmp/publish.log" >&2; fail "npm publish $name@$version failed"; }
  done <"$tmp/states"
  while read -r n name version integrity st; do
    if [ "$st" = absent ]; then read_back "$name" "$version" "$integrity" next; else read_back "$name" "$version" "$integrity"; fi
    note "$name@$version is on the registry: $integrity, with its provenance"
  done <"$tmp/states"
  write_record "$release" "$file"
  printf '%s\n' "$file"
}

# ---- latest ----------------------------------------------------------------------------------
latest() {
  local file=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --record) [ $# -ge 2 ] || refuse "--record needs a file"; file="$2"; shift 2 ;;
      --registry) [ $# -ge 2 ] || refuse "--registry needs a value"; registry_arg "$2"; shift 2 ;;
      *) refuse "latest takes --record <file> [--registry <url>]" ;;
    esac
  done
  [ -n "$file" ] || refuse "latest needs --record <file>"
  publishing_env latest
  record_ok "$file" || fail "$file isn't a stage's npm record: nothing moved"
  local name version integrity current status
  # Every version first: on the registry with the record's bytes and its provenance.
  while read -r name version integrity; do
    READ_TRIES=1 read_back "$name" "$version" "$integrity"
  done <"$file"
  npm_cli
  while read -r name version integrity; do
    status=0
    packument "$name" || status=$?
    [ "$status" -eq 0 ] || fail "the registry didn't answer for $name"
    current="$(jq -r '."dist-tags".latest // empty' "$tmp/packument.json")"
    if [ "$current" = "$version" ]; then
      note "$name's latest is $version already: skipped"
      continue
    fi
    # A patch of an older line never takes latest from a newer one (the GitHub Release's rule).
    if telflo_version_ok "$current" && version_newer "$current" "$version"; then
      note "$name's latest is $current, a higher version: kept ($version stays on its own dist-tags)"
      continue
    fi
    note "$name: latest ${current:-unset} -> $version (trusted publishing)"
    npm_run dist-tag add "$name@$version" latest </dev/null >"$tmp/dist-tag.log" 2>&1 \
      || { tail -n 20 "$tmp/dist-tag.log" >&2; fail "npm dist-tag add $name@$version latest failed"; }
    read_back "$name" "$version" "$integrity" latest
    note "$name's latest is $version"
  done <"$file"
}

# ---- spent -----------------------------------------------------------------------------------
spent() {
  local commit=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --commit) [ $# -ge 2 ] || refuse "--commit needs a value"; commit="$2"; shift 2 ;;
      --registry) [ $# -ge 2 ] || refuse "--registry needs a value"; registry_arg "$2"; shift 2 ;;
      *) refuse "spent takes --commit <sha> [--registry <url>]" ;;
    esac
  done
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || refuse "--commit must be a commit, 40 hex"
  local spec name folder version status latest_version tags problems=0
  for spec in $PACKAGES; do
    name="${spec%%:*}"; folder="${spec#*:}"; folder="${folder%%:*}"
    version="$(git -C "$ROOT" show "$commit:$folder/package.json" 2>/dev/null | jq -r .version 2>/dev/null || true)"
    telflo_version_ok "$version" || fail "$folder/package.json at $commit has no x.y.z version"
    status=0
    packument "$name" || status=$?
    case "$status" in
      0) ;;
      3) echo "$PROGRAM: $name@$version: not on npm, nothing spent"; continue ;;
      *) echo "$PROGRAM: the registry didn't answer for $name: check $name@$version by hand (npm view $name versions)" >&2
         problems=$((problems + 1)); continue ;;
    esac
    if ! jq -e --arg v "$version" '.versions | type == "object" and has($v)' "$tmp/packument.json" >/dev/null 2>&1; then
      echo "$PROGRAM: $name@$version: not on npm, nothing spent"
      continue
    fi
    latest_version="$(jq -r '."dist-tags".latest // empty' "$tmp/packument.json")"
    if [ "$latest_version" = "$version" ]; then
      echo "$PROGRAM: $name@$version is $name's latest: an earlier release shipped it, nothing spent"
      continue
    fi
    tags="$(jq -r --arg v "$version" '[."dist-tags" | to_entries[] | select(.value == $v) | .key] | join(", ")' "$tmp/packument.json")"
    echo "$PROGRAM: $name@$version is on npm (dist-tags: ${tags:-none}) and was never released: it is never published again"
    echo "$PROGRAM:   if the fix changes $name, its next version replaces it; then a maintainer deprecates this one with their own npm login: npm deprecate $name@$version \"Never released: its release stage was abandoned. Install the latest version.\""
    echo "$PROGRAM:   if the fix doesn't change $name, the next stage packs the same bytes and reuses $version: leave it as it is"
  done
  [ "$problems" -eq 0 ] || fail "$problems package(s) couldn't be checked on npm"
}

action="${1:-}"
[ -n "$action" ] || usage
shift
case "$action" in
  pack) pack "$@" ;;
  check) check "$@" ;;
  record) record "$@" ;;
  publish) publish "$@" ;;
  latest) latest "$@" ;;
  spent) spent "$@" ;;
  -h | --help) usage ;;
  *) usage ;;
esac
