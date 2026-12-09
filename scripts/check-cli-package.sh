#!/usr/bin/env bash
# The package check of the CLI (telflo-core/apps/cli) or the MCP server
# (telflo-core/apps/mcp): its `npm pack` tarball installs and runs ALONE,
# with no workspace beside it, and ships only what it should: what the
# release publishes to npm (docs/releasing.md).
#
#   bash scripts/check-cli-package.sh [--workspace cli|mcp] [--tarball <file>] [--keep <dir>] [--cache <dir>]
#
# --workspace: which package (default cli). The MCP server's tarball holds
#   package.json, README.md, LICENSE and dist/** only, and its bin is
#   telflo-mcp, checked with --version alone (with no argument it serves
#   over stdio).
# --tarball <file>: check that tarball instead of packing one (the
#   release's, which scripts/release/npm.sh pack made); step 1 is skipped.
#
# 1. `npm pack -w @telflo/<workspace>` (its prepack builds dist/) into a temporary
#    folder, with a temporary HOME, npm config and TELFLO_CLI_CONFIG_DIR:
#    nothing reads or writes the user's own.
# 2. The tarball holds only package.json, README.md, LICENSE, dist/** and
#    skills/** (the CLI's), each under package/; its manifest is
#    @telflo/<workspace>, "Apache-2.0", has no "private", names the
#    repository as provenance needs it (git, git+https://github.com/telflo/telflo.git,
#    directory telflo-core/apps/<workspace>), has the publishConfig
#    {"access": "public"} and nothing more (no registry, no tag), and
#    declares no dependency at all (each package bundles everything it runs
#    into dist/index.js); no dist/**/*.js imports anything from `@telflo/`
#    (a workspace package isn't installed beside a tarball).
# 3. The tarball is installed `-g --offline` into a temporary prefix with
#    an empty npm cache: any dependency would fail the install. Its
#    node_modules holds nothing. (Were a dependency declared, it would be
#    cached first with `npm cache add`, a read of the public registry
#    unless --cache names a cache that already holds it.)
# 4. The installed `telflo -V` prints the package's version and `--help`
#    exits 0 (the MCP server: `telflo-mcp --version`), with an empty
#    environment but PATH.
# 5. dist/index.js copied alone into an empty folder prints the same
#    version: the bundle needs nothing beside it.
#
# --keep <dir>: install into <dir> (an empty or new folder) and keep it; the
#   stack smoke's TELFLO_SMOKE_CLI is then <dir>/lib/node_modules/@telflo/cli/dist/index.js.
# --cache <dir>: the npm cache to use and keep (default: a temporary one).
#
# Nothing is published: this script never runs npm publish, login or
# any registry write (the release workflow publishes, scripts/release/npm.sh).
set -euo pipefail

usage() {
  echo "usage: bash scripts/check-cli-package.sh [--workspace cli|mcp] [--tarball <file>] [--keep <dir>] [--cache <dir>]" >&2
  exit 2
}

workspace="cli"
given=""
keep=""
cache=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --workspace) [ "$#" -ge 2 ] || usage; workspace=$2; shift 2 ;;
    --tarball) [ "$#" -ge 2 ] || usage; given=$2; shift 2 ;;
    --keep) [ "$#" -ge 2 ] || usage; keep=$2; shift 2 ;;
    --cache) [ "$#" -ge 2 ] || usage; cache=$2; shift 2 ;;
    *) usage ;;
  esac
done

case "$workspace" in
  cli) bin="telflo"; extra_files="skills" ;;
  mcp) bin="telflo-mcp"; extra_files="" ;;
  *) usage ;;
esac
package="@telflo/$workspace"

repo_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
core="$repo_dir/telflo-core"

work=$(mktemp -d "${TMPDIR:-/tmp}/telflo-$workspace-package.XXXXXX")
cleanup() {
  cd /
  rm -rf "$work"
}
trap cleanup EXIT

fail() {
  echo "check-cli-package: FAIL: $*" >&2
  exit 1
}

mkdir -p "$work/home" "$work/pack" "$work/unpacked"
mkdir -m 700 "$work/config"
: >"$work/npmrc"
: >"$work/npmrc-global"
[ -n "$cache" ] || cache="$work/npm-cache"
mkdir -p "$cache"

if [ -n "$keep" ]; then
  if [ -e "$keep" ] && [ -n "$(ls -A "$keep")" ]; then fail "--keep's folder isn't empty: $keep"; fi
  mkdir -p "$keep"
  prefix=$(cd "$keep" && pwd)
else
  prefix="$work/prefix"
  mkdir -p "$prefix"
fi

# npm and the CLI see only this run's folders.
export HOME="$work/home"
export npm_config_userconfig="$work/npmrc"
export npm_config_globalconfig="$work/npmrc-global"
export npm_config_cache="$cache"
export npm_config_update_notifier=false
export npm_config_fund=false
export npm_config_audit=false
export TELFLO_CLI_CONFIG_DIR="$work/config"
unset XDG_CONFIG_HOME TELFLO_TOKEN TELFLO_SERVER TELFLO_ORG TELFLO_CONFIG_DIR

if [ -n "$given" ]; then
  [ -f "$given" ] && [ ! -L "$given" ] || fail "--tarball $given isn't a file"
  tarball="$(cd "$(dirname "$given")" && pwd)/$(basename "$given")"
  echo "check-cli-package: checking $package's tarball $tarball"
else
  echo "check-cli-package: packing $package"
  (cd "$core" && npm pack -w "$package" --pack-destination "$work/pack" --json >"$work/pack.json" 2>"$work/pack.log") ||
    { cat "$work/pack.log" >&2; fail "npm pack failed"; }

  tarball=$(node -e '
    const [entry] = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    process.stdout.write(entry.filename.replace(/^@/, "").replace(/\//, "-"));
  ' "$work/pack.json")
  tarball="$work/pack/$tarball"
  [ -f "$tarball" ] || fail "npm pack wrote no tarball"
fi

# The files as the tarball holds them: every entry under package/ (the folders left out).
tar -tzf "$tarball" >"$work/members.txt" 2>/dev/null || fail "$tarball isn't a readable .tgz"
if grep -v '^package/' "$work/members.txt" >"$work/outside.txt"; then
  cat "$work/outside.txt" >&2
  fail "the tarball holds entries outside package/"
fi
sed -n 's#^package/##p' "$work/members.txt" | grep -v '/$' >"$work/files.txt" || true

echo "check-cli-package: the tarball's files"
node -e '
  const paths = require("node:fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean);
  const extra = process.argv[2];
  const allowed = (path) => path === "package.json" || path === "README.md" || path === "LICENSE" || /^dist\/.+/.test(path) || (extra !== "" && path.startsWith(extra + "/"));
  const others = paths.filter((path) => !allowed(path));
  if (others.length > 0) { console.error("files the tarball may not hold: " + others.join(", ")); process.exit(1); }
  for (const needed of ["package.json", "LICENSE", "dist/index.js"]) {
    if (!paths.includes(needed)) { console.error("the tarball lacks " + needed); process.exit(1); }
  }
  if (paths.some((path) => /\.(d\.ts|map|tsbuildinfo)$/.test(path) || /\.test\.js$/.test(path))) {
    console.error("the tarball holds declarations, maps, build info or tests"); process.exit(1);
  }
  console.log("  " + paths.length + " files: package.json, README.md, LICENSE, dist/**" + (extra === "" ? "" : " and " + extra + "/**") + " only");
' "$work/files.txt" "$extra_files" || fail "the tarball holds the wrong files"

tar -xzf "$tarball" -C "$work/unpacked"
manifest="$work/unpacked/package/package.json"
node -e '
  const manifest = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  const workspace = process.argv[3];
  const problems = [];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (manifest.name !== "@telflo/" + workspace) problems.push("the name is " + JSON.stringify(manifest.name) + ", not @telflo/" + workspace);
  if ("private" in manifest) problems.push("\"private\" is set (the release publishes this package)");
  const repository = { type: "git", url: "git+https://github.com/telflo/telflo.git", directory: "telflo-core/apps/" + workspace };
  if (!same(manifest.repository, repository)) problems.push("repository is not " + JSON.stringify(repository) + " (provenance checks it)");
  if (!same(manifest.publishConfig, { access: "public" })) problems.push("publishConfig is not exactly {\"access\":\"public\"}");
  if (manifest.license !== "Apache-2.0") problems.push("the license is not Apache-2.0");
  if (manifest.bin?.[process.argv[2]] !== "dist/index.js") problems.push("bin." + process.argv[2] + " is not dist/index.js");
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    problems.push((name.startsWith("@telflo/") ? "a workspace runtime dependency: " : "a runtime dependency (bundle it): ") + name);
  }
  if (problems.length > 0) { console.error(problems.join("; ")); process.exit(1); }
' "$manifest" "$bin" "$workspace" || fail "the packed manifest"
echo "check-cli-package: the manifest is $package, Apache-2.0, public with this repository, and declares no dependency"

if grep -rlE --include='*.js' "(from|import)[[:space:]]*\(?[[:space:]]*[\"']@telflo/|require\([[:space:]]*[\"']@telflo/" "$work/unpacked/package/dist" >"$work/imports.txt"; then
  cat "$work/imports.txt" >&2
  fail "dist/ imports from @telflo/"
fi
echo "check-cli-package: dist/ imports nothing from @telflo/"

dependencies=$(node -e '
  const manifest = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  console.log(Object.entries(manifest.dependencies ?? {}).map(([name, version]) => name + "@" + version).join(" "));
' "$manifest")
if [ -n "$dependencies" ]; then
  echo "check-cli-package: caching $dependencies"
  # shellcheck disable=SC2086 # one word per dependency
  (cd "$work" && npm cache add $dependencies) >"$work/cache.log" 2>&1 || { cat "$work/cache.log" >&2; fail "npm cache add failed"; }
else
  echo "check-cli-package: no dependency to cache"
fi

echo "check-cli-package: installing the tarball alone, offline"
npm install -g --prefix "$prefix" --offline --no-audit --no-fund "$tarball" >"$work/install.log" 2>&1 ||
  { cat "$work/install.log" >&2; fail "the tarball didn't install alone"; }

installed="$prefix/lib/node_modules/$package"
[ -f "$installed/dist/index.js" ] || fail "the install has no dist/index.js"
[ ! -L "$installed" ] || fail "the install is a link, not a copy"
expected_modules=$(node -e '
  const manifest = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  console.log(Object.keys(manifest.dependencies ?? {}).sort().join(" "));
' "$manifest")
installed_modules=""
if [ -d "$installed/node_modules" ]; then
  installed_modules=$(cd "$installed/node_modules" && { ls -A | grep -v '^\.' || true; } | sort | tr '\n' ' ' | sed 's/ $//')
fi
[ "$installed_modules" = "$expected_modules" ] || fail "the install's node_modules holds [$installed_modules], not [$expected_modules]"

node_dir=$(dirname "$(command -v node)")
version=$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version)' "$manifest")
if [ "$workspace" = "cli" ]; then version_flag="-V"; else version_flag="--version"; fi
printed=$(env -i PATH="$prefix/bin:$node_dir:/usr/bin:/bin" HOME="$work/home" TELFLO_CLI_CONFIG_DIR="$work/config" "$bin" "$version_flag" </dev/null) ||
  fail "$bin $version_flag failed"
[ "$printed" = "$version" ] || fail "$bin $version_flag printed $printed, not $version"
if [ "$workspace" = "cli" ]; then
  env -i PATH="$prefix/bin:$node_dir:/usr/bin:/bin" HOME="$work/home" TELFLO_CLI_CONFIG_DIR="$work/config" telflo --help >"$work/help.txt" ||
    fail "telflo --help failed"
  grep -q "Usage: telflo" "$work/help.txt" || fail "telflo --help printed no usage"
  echo "check-cli-package: the installed telflo -V prints $version and --help exits 0"
else
  echo "check-cli-package: the installed $bin $version_flag prints $version"
fi

# The bundle alone: dist/index.js copied into an empty folder, nothing beside it, still runs
# (its version is written in at build time; it reads no package.json).
mkdir "$work/alone"
cp "$work/unpacked/package/dist/index.js" "$work/alone/$bin.js"
alone=$(env -i PATH="$node_dir:/usr/bin:/bin" HOME="$work/home" TELFLO_CLI_CONFIG_DIR="$work/config" node "$work/alone/$bin.js" "$version_flag" </dev/null) ||
  fail "dist/index.js alone: $version_flag failed"
[ "$alone" = "$version" ] || fail "dist/index.js alone printed $alone, not $version"
echo "check-cli-package: dist/index.js alone, in an empty folder, prints $version"

if [ -n "$keep" ]; then
  echo "check-cli-package: kept the install: $installed/dist/index.js"
fi
echo "check-cli-package: OK"
