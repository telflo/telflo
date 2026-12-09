#!/bin/bash
# Tests for scripts/release/npm.sh. Offline: a stand-in registry (python3's
# http.server on 127.0.0.1, serving a folder of package documents) and a
# stand-in npm (a tarball tools.sh fetches from a test lock, whose
# bin/npm-cli.js records its arguments and environment and writes the
# registry's documents as `publish` and `dist-tag add` would). The real pack
# runs too when telflo-core's node_modules are there (SKIP otherwise).
# Run:  bash scripts/release/npm.test.sh   (bash 3.2 compatible)
set -u
TMPDIR="$(cd -- "${TMPDIR:-/tmp}" && pwd)" || exit 1; export TMPDIR
unset CI GITHUB_ACTIONS GITHUB_REPOSITORY ACTIONS_ID_TOKEN_REQUEST_URL ACTIONS_ID_TOKEN_REQUEST_TOKEN NODE_AUTH_TOKEN NPM_TOKEN
for v in $(env | sed -n 's/^\([Nn][Pp][Mm]_[Cc][Oo][Nn][Ff][Ii][Gg]_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done
root="$(cd "$(dirname "$0")/../.." && pwd)"
script="$root/scripts/release/npm.sh"
shell="${BASH:-bash}"

failures=0
skips=0
check() {
  if eval "$2"; then echo "ok   - $1"; else
    echo "FAIL - $1"; failures=$((failures + 1))
    printf '%s\n' "${out:-}" | head -n 12 | sed 's/^/    | /'
  fi
}
skip() { echo "SKIP - $1 ($2)"; skips=$((skips + 1)); }

tmp="$(mktemp -d "${TMPDIR:-/tmp}/npm-test.XXXXXX")" || exit 1
server_pid=""
cleanup() { [ -z "$server_pid" ] || kill "$server_pid" 2>/dev/null; rm -rf "$tmp"; }
trap cleanup EXIT
integrity() { printf 'sha512-%s' "$(openssl dgst -sha512 -binary "$1" | openssl base64 -A)"; }

# --- the stand-in registry -------------------------------------------------------------------
reg="$tmp/registry"
mkdir -p "$reg/@telflo"
port="$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
python3 -I -m http.server "$port" --bind 127.0.0.1 --directory "$reg" >"$tmp/server.log" 2>&1 &
server_pid=$!
disown "$server_pid" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  curl -s -o /dev/null "http://127.0.0.1:$port/" && break
  sleep 0.25
done
REG="http://127.0.0.1:$port/"
# A closed port: a registry that doesn't answer.
dead_port="$(python3 -I -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
DEAD="http://127.0.0.1:$dead_port/"
# document <name> <json>: the registry's document of @telflo/<name>.
document() { printf '%s\n' "$2" >"$reg/@telflo/$1"; }
forget() { rm -f "$reg/@telflo/cli" "$reg/@telflo/mcp"; }

# --- tarballs like npm pack's ----------------------------------------------------------------
# tarball <dir> <name> <version> [<extra json>]: <dir>/telflo-<name>-<version>.tgz.
tarball() {
  local dir="$1" name="$2" version="$3" extra="${4:-}" work
  work="$(mktemp -d "$tmp/pack.XXXXXX")"
  mkdir -p "$work/package" "$dir"
  printf '{"name":"@telflo/%s","version":"%s"%s}\n' "$name" "$version" "$extra" >"$work/package/package.json"
  printf 'console.log("%s")\n' "$version" >"$work/package/index.js"
  (cd "$work" && COPYFILE_DISABLE=1 tar -czf "$dir/telflo-$name-$version.tgz" package)
}
rel="$tmp/release"
tarball "$rel" cli 1.2.3
tarball "$rel" mcp 0.4.5
cli_i="$(integrity "$rel/telflo-cli-1.2.3.tgz")"
mcp_i="$(integrity "$rel/telflo-mcp-0.4.5.tgz")"
other_i="sha512-$(printf 'other' | openssl dgst -sha512 -binary | openssl base64 -A)"
PROV='"attestations":{"url":"x","provenance":{"predicateType":"https://slsa.dev/provenance/v1"}}'

# --- the stand-in npm, fetched by tools.sh from a test lock ----------------------------------
fake="$tmp/fake-npm"
mkdir -p "$fake/package/bin"
printf '{"name":"npm","version":"11.21.3"}\n' >"$fake/package/package.json"
cat >"$fake/package/bin/npm-cli.js" <<'JS'
// The stand-in npm: records its argv and environment, and acts on the registry's folder.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const args = process.argv.slice(2);
const log = process.env.FAKE_NPM_LOG;
fs.appendFileSync(log, JSON.stringify({ args, cwd: process.cwd(), home: process.env.HOME, userconfig: process.env.npm_config_userconfig,
  userconfigBytes: fs.statSync(process.env.npm_config_userconfig).size, cache: process.env.npm_config_cache }) + "\n");
if (process.env.FAKE_NPM_FAIL === "1") { console.error("npm error E403"); process.exit(1); }
const dir = process.env.FAKE_REGISTRY_DIR;
const docOf = (name) => {
  const file = dir + "/" + name;
  return { file, doc: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { name, versions: {}, "dist-tags": {} } };
};
if (args[0] === "publish") {
  const tgz = args[1];
  const manifest = JSON.parse(execFileSync("tar", ["-xzOf", tgz, "package/package.json"], { encoding: "utf8" }));
  const integrity = "sha512-" + crypto.createHash("sha512").update(fs.readFileSync(tgz)).digest("base64");
  const { file, doc } = docOf(manifest.name);
  const dist = { integrity };
  if (process.env.FAKE_NPM_PROVENANCE !== "0") dist.attestations = { url: "x", provenance: { predicateType: "https://slsa.dev/provenance/v1" } };
  doc.versions[manifest.version] = { dist };
  doc["dist-tags"][args[args.indexOf("--tag") + 1]] = manifest.version;
  if (!doc["dist-tags"].latest) doc["dist-tags"].latest = manifest.version;
  fs.writeFileSync(file, JSON.stringify(doc));
} else if (args[0] === "dist-tag" && args[1] === "add") {
  const at = args[2].lastIndexOf("@");
  const { file, doc } = docOf(args[2].slice(0, at));
  doc["dist-tags"][args[3]] = args[2].slice(at + 1);
  fs.writeFileSync(file, JSON.stringify(doc));
}
JS
(cd "$fake" && COPYFILE_DISABLE=1 tar -czf "$tmp/npm.tgz" package)
cat >"$tmp/tools.lock" <<EOF
tool npm 11.21.3 test-plat file://$tmp/npm.tgz $(shasum -a 256 "$tmp/npm.tgz" | cut -c1-64) test - -
EOF
TOOLENV=(TELFLO_TOOLS_DIR="$tmp/.tools" TELFLO_TOOLS_LOCK="$tmp/tools.lock" TELFLO_TOOLS_PLATFORM=test-plat)
env "${TOOLENV[@]}" "$shell" "$root/scripts/release/tools.sh" fetch npm >/dev/null 2>&1
check "the stand-in npm is fetched and checked by tools.sh" "env ${TOOLENV[*]} $shell $root/scripts/release/tools.sh path npm >/dev/null 2>&1"
npmlog="$tmp/npm.log"
: >"$npmlog"
ACTIONS=(GITHUB_ACTIONS=true GITHUB_REPOSITORY=telflo/telflo ACTIONS_ID_TOKEN_REQUEST_URL=https://token.invalid ACTIONS_ID_TOKEN_REQUEST_TOKEN=t
  "${TOOLENV[@]}" FAKE_NPM_LOG="$npmlog" FAKE_REGISTRY_DIR="$reg" TELFLO_NPM_READ_PAUSE=0)

run() { # <env assignments...> -- <args...>: sets rc, out
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do envs+=("$1"); shift; done
  shift
  out="$(env TMPDIR="$tmp" ${envs[@]+"${envs[@]}"} "$shell" "$script" "$@" 2>&1 </dev/null)"; rc=$?
}
has() { printf '%s\n' "$out" | grep -qF -- "$1"; }
calls() { grep -c '' "$npmlog"; }

# --- usage and arguments ---------------------------------------------------------------------
run -- ; check "no step: usage (exit 2)" "[ $rc -eq 2 ] && has 'usage: scripts/release/npm.sh pack'"
run -- bogus; check "an unknown step: usage (exit 2)" "[ $rc -eq 2 ]"
for bad in https://registry.example.com/ http://10.0.0.1:4873/ "http://127.0.0.1:4873" http://127.0.0.1:0/; do
  run -- check --release "$rel" --registry "$bad"
  check "check --registry $bad refused (exit 2)" "[ $rc -eq 2 ] && has 'refused: --registry'"
done
run -- check; check "check without --release: refused (exit 2)" "[ $rc -eq 2 ]"
run -- check --release "$tmp/missing" --registry "$REG"; check "check on a missing folder: refused (exit 2)" "[ $rc -eq 2 ]"
run CI=true TELFLO_NPM_READ_PAUSE=0 -- check --release "$rel" --registry "$REG"
check "TELFLO_NPM_READ_PAUSE with CI set: refused (exit 2)" "[ $rc -eq 2 ] && has 'never with CI set'"

# --- check -----------------------------------------------------------------------------------
forget
run -- check --release "$rel" --registry "$REG"
check "check: neither package on the registry: both to be published (exit 0)" \
  "[ $rc -eq 0 ] && has '@telflo/cli@1.2.3 isn'\''t on the registry: to be published' && has '@telflo/mcp@0.4.5 isn'\''t on the registry'"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"1.2.2\":{\"dist\":{\"integrity\":\"$other_i\"}}},\"dist-tags\":{\"latest\":\"1.2.2\"}}"
run -- check --release "$rel" --registry "$REG"
check "check: the package is there, this version isn't: to be published" "[ $rc -eq 0 ] && has '@telflo/cli@1.2.3 isn'\''t on the registry'"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"1.2.3\":{\"dist\":{\"integrity\":\"$cli_i\"}}},\"dist-tags\":{\"latest\":\"1.2.3\"}}"
run -- check --release "$rel" --registry "$REG"
check "check: the version is there with the same bytes: skipped (exit 0)" "[ $rc -eq 0 ] && has '@telflo/cli@1.2.3 is on the registry with this tarball'\''s bytes'"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"1.2.3\":{\"dist\":{\"integrity\":\"$other_i\"}}},\"dist-tags\":{\"latest\":\"1.2.3\"}}"
run -- check --release "$rel" --registry "$REG"
check "check: the version is there with other bytes: exit 1, bump it" "[ $rc -eq 1 ] && has 'bump @telflo/cli'\''s version' && has 'nothing staged'"
document cli '{"broken":'
run -- check --release "$rel" --registry "$REG"
check "check: a document that isn't JSON: exit 1, can't tell" "[ $rc -eq 1 ] && has 'didn'\''t answer for @telflo/cli'"
forget
run -- check --release "$rel" --registry "$DEAD"
check "check: a registry that doesn't answer: exit 1" "[ $rc -eq 1 ] && has 'didn'\''t answer'"
tarball "$tmp/two" cli 1.2.3; tarball "$tmp/two" cli 1.2.4; tarball "$tmp/two" mcp 0.4.5
run -- check --release "$tmp/two" --registry "$REG"
check "check: two CLI tarballs: exit 1" "[ $rc -eq 1 ] && has 'exactly one telflo-cli-<version>.tgz'"
tarball "$tmp/nomcp" cli 1.2.3
run -- check --release "$tmp/nomcp" --registry "$REG"
check "check: no MCP tarball: exit 1" "[ $rc -eq 1 ] && has 'exactly one telflo-mcp-<version>.tgz'"
tarball "$tmp/private" cli 1.2.3 ',"private":true'; tarball "$tmp/private" mcp 0.4.5
run -- check --release "$tmp/private" --registry "$REG"
check "check: a manifest with \"private\": exit 1" "[ $rc -eq 1 ] && has 'without \"private\"'"
mkdir -p "$tmp/renamed"; cp "$rel/telflo-cli-1.2.3.tgz" "$tmp/renamed/telflo-cli-1.2.9.tgz"; cp "$rel/telflo-mcp-0.4.5.tgz" "$tmp/renamed/"
run -- check --release "$tmp/renamed" --registry "$REG"
check "check: a file name whose version isn't its manifest's: exit 1" "[ $rc -eq 1 ] && has 'isn'\''t @telflo/cli 1.2.9'"

# --- record ----------------------------------------------------------------------------------
run -- record --release "$rel" --out "$tmp/npm.txt"
check "record: the two lines, CLI then MCP, each its integrity" \
  "[ $rc -eq 0 ] && [ \"\$(cat $tmp/npm.txt)\" = \"@telflo/cli 1.2.3 $cli_i
@telflo/mcp 0.4.5 $mcp_i\" ]"
run -- record --release "$rel" --out "$tmp/npm.txt"
check "record: an existing file is never overwritten (exit 1)" "[ $rc -eq 1 ] && has 'never overwritten'"

# --- publish: refusals -----------------------------------------------------------------------
run -- publish --release "$rel" --out "$tmp/p0.txt" --registry "$REG"
check "publish off GitHub Actions: refused (exit 2)" "[ $rc -eq 2 ] && has 'GitHub Actions job only'"
run "${ACTIONS[@]}" GITHUB_REPOSITORY=someone/fork -- publish --release "$rel" --out "$tmp/p0.txt" --registry "$REG"
check "publish for another repository: refused (exit 2)" "[ $rc -eq 2 ] && has 'telflo/telflo'"
run "${ACTIONS[@]}" ACTIONS_ID_TOKEN_REQUEST_TOKEN= -- publish --release "$rel" --out "$tmp/p0.txt" --registry "$REG"
check "publish without the job's OIDC token: refused (exit 2)" "[ $rc -eq 2 ] && has 'id-token: write'"
for set in NPM_TOKEN=x NODE_AUTH_TOKEN=x npm_config_registry=https://evil.invalid/ NPM_CONFIG_USERCONFIG=/x; do
  run "${ACTIONS[@]}" "$set" -- publish --release "$rel" --out "$tmp/p0.txt" --registry "$REG"
  check "publish with ${set%%=*} set: refused (exit 2), npm never run" "[ $rc -eq 2 ] && has '${set%%=*}' && [ \$(calls) -eq 0 ]"
done
run "${ACTIONS[@]}" -- publish --release "$rel" --out "$tmp/no-such-dir/npm.txt" --registry "$REG"
check "publish --out in a missing folder: refused (exit 2)" "[ $rc -eq 2 ]"

# --- publish ---------------------------------------------------------------------------------
forget; : >"$npmlog"
run "${ACTIONS[@]}" -- publish --release "$rel" --out "$tmp/p1.txt" --registry "$REG"
check "publish: both absent, both published with next, read back, the record written (exit 0)" \
  "[ $rc -eq 0 ] && [ \$(calls) -eq 2 ] && [ \"\$(cat $tmp/p1.txt)\" = \"@telflo/cli 1.2.3 $cli_i
@telflo/mcp 0.4.5 $mcp_i\" ]"
check "publish: npm publish <the tarball> --tag next --access public --registry <it>, nothing else" \
  "jq -e --arg t '$rel/telflo-cli-1.2.3.tgz' --arg r '$REG' 'select(.args[1] | endswith(\"telflo-cli-1.2.3.tgz\")) | .args == [\"publish\", \$t, \"--tag\", \"next\", \"--access\", \"public\", \"--registry\", \$r]' $npmlog >/dev/null"
check "publish: npm runs with its own HOME, an empty user config and cache, from an empty folder" \
  "jq -e --arg h \"\$HOME\" 'select(.home == \$h or .userconfigBytes != 0 or (.cwd | endswith(\"/run\") | not))' $npmlog >/dev/null; [ \$? -eq 4 ]"
check "publish: next on the new versions, latest left alone by the step" \
  "jq -e '.\"dist-tags\".next == \"1.2.3\"' $reg/@telflo/cli >/dev/null"
: >"$npmlog"
run "${ACTIONS[@]}" -- publish --release "$rel" --out "$tmp/p2.txt" --registry "$REG"
check "publish again (a re-run): both there with the same bytes: nothing published, the record written" \
  "[ $rc -eq 0 ] && [ \$(calls) -eq 0 ] && has 'skipped' && cmp -s $tmp/p1.txt $tmp/p2.txt"
document mcp "{\"name\":\"@telflo/mcp\",\"versions\":{\"0.4.5\":{\"dist\":{\"integrity\":\"$other_i\",$PROV}}},\"dist-tags\":{\"latest\":\"0.4.5\"}}"
run "${ACTIONS[@]}" -- publish --release "$rel" --out "$tmp/p3.txt" --registry "$REG"
check "publish: a version there with other bytes: exit 1 before any publish, no record" "[ $rc -eq 1 ] && [ \$(calls) -eq 0 ] && [ ! -e $tmp/p3.txt ]"
forget; : >"$npmlog"
run "${ACTIONS[@]}" FAKE_NPM_PROVENANCE=0 -- publish --release "$rel" --out "$tmp/p4.txt" --registry "$REG"
check "publish: a version published with no provenance attestation: exit 1, no record" \
  "[ $rc -eq 1 ] && has 'no provenance attestation' && [ ! -e $tmp/p4.txt ]"
forget; : >"$npmlog"
run "${ACTIONS[@]}" FAKE_NPM_FAIL=1 -- publish --release "$rel" --out "$tmp/p5.txt" --registry "$REG"
check "publish: npm publish failing: exit 1, its output shown, no record" "[ $rc -eq 1 ] && has 'npm error E403' && has 'npm publish @telflo/cli@1.2.3 failed' && [ ! -e $tmp/p5.txt ]"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"1.2.3\":{\"dist\":{\"integrity\":\"$cli_i\",$PROV}}},\"dist-tags\":{\"latest\":\"1.2.3\"}}"
: >"$npmlog"
run "${ACTIONS[@]}" -- publish --release "$rel" --out "$tmp/p6.txt" --registry "$REG"
check "publish: one package there already (unchanged), the other published: one npm call" \
  "[ $rc -eq 0 ] && [ \$(calls) -eq 1 ] && jq -e '.args[1] | endswith(\"telflo-mcp-0.4.5.tgz\")' $npmlog >/dev/null"

# --- latest ----------------------------------------------------------------------------------
run -- latest --record "$tmp/p1.txt" --registry "$REG"
check "latest off GitHub Actions: refused (exit 2)" "[ $rc -eq 2 ]"
printf '@telflo/cli 1.2.3 %s\n' "$cli_i" >"$tmp/short.txt"
run "${ACTIONS[@]}" -- latest --record "$tmp/short.txt" --registry "$REG"
check "latest: a record without the MCP server's line: exit 1, nothing moved" "[ $rc -eq 1 ] && has 'isn'\''t a stage'\''s npm record'"
printf '@telflo/mcp 0.4.5 %s\n@telflo/cli 1.2.3 %s\n' "$mcp_i" "$cli_i" >"$tmp/swapped.txt"
run "${ACTIONS[@]}" -- latest --record "$tmp/swapped.txt" --registry "$REG"
check "latest: a record in another order: exit 1" "[ $rc -eq 1 ]"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"0.0.0\":{\"dist\":{\"integrity\":\"$other_i\"}},\"1.2.3\":{\"dist\":{\"integrity\":\"$cli_i\",$PROV}}},\"dist-tags\":{\"latest\":\"0.0.0\",\"next\":\"1.2.3\"}}"
document mcp "{\"name\":\"@telflo/mcp\",\"versions\":{\"0.4.5\":{\"dist\":{\"integrity\":\"$mcp_i\",$PROV}}},\"dist-tags\":{\"latest\":\"0.4.5\",\"next\":\"0.4.5\"}}"
: >"$npmlog"
run "${ACTIONS[@]}" -- latest --record "$tmp/p1.txt" --registry "$REG"
check "latest: the CLI moved from the placeholder to 1.2.3, the MCP server's already there (skipped)" \
  "[ $rc -eq 0 ] && [ \$(calls) -eq 1 ] && has 'latest is 0.4.5 already: skipped' && jq -e '.\"dist-tags\".latest == \"1.2.3\" and .\"dist-tags\".next == \"1.2.3\"' $reg/@telflo/cli >/dev/null"
check "latest: npm dist-tag add @telflo/cli@1.2.3 latest --registry <it>" \
  "jq -e --arg r '$REG' '.args == [\"dist-tag\", \"add\", \"@telflo/cli@1.2.3\", \"latest\", \"--registry\", \$r]' $npmlog >/dev/null"
: >"$npmlog"
run "${ACTIONS[@]}" -- latest --record "$tmp/p1.txt" --registry "$REG"
check "latest again (a re-run): both there already, no npm call" "[ $rc -eq 0 ] && [ \$(calls) -eq 0 ]"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"1.2.3\":{\"dist\":{\"integrity\":\"$cli_i\",$PROV}},\"1.10.0\":{}},\"dist-tags\":{\"latest\":\"1.10.0\",\"next\":\"1.2.3\"}}"
: >"$npmlog"
run "${ACTIONS[@]}" -- latest --record "$tmp/p1.txt" --registry "$REG"
check "latest: a higher version is latest (a patch of an older line): kept, no npm call" \
  "[ $rc -eq 0 ] && [ \$(calls) -eq 0 ] && has 'latest is 1.10.0, a higher version: kept' && jq -e '.\"dist-tags\".latest == \"1.10.0\"' $reg/@telflo/cli >/dev/null"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"1.2.3\":{\"dist\":{\"integrity\":\"$other_i\",$PROV}}},\"dist-tags\":{\"latest\":\"0.0.0\"}}"
: >"$npmlog"
run "${ACTIONS[@]}" -- latest --record "$tmp/p1.txt" --registry "$REG"
check "latest: the registry's bytes aren't the record's: exit 1, nothing moved" "[ $rc -eq 1 ] && [ \$(calls) -eq 0 ] && has 'not $cli_i'"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"1.2.3\":{\"dist\":{\"integrity\":\"$cli_i\"}}},\"dist-tags\":{\"latest\":\"0.0.0\"}}"
run "${ACTIONS[@]}" -- latest --record "$tmp/p1.txt" --registry "$REG"
check "latest: a version without provenance: exit 1, nothing moved" "[ $rc -eq 1 ] && [ \$(calls) -eq 0 ] && has 'no provenance attestation'"
forget
run "${ACTIONS[@]}" -- latest --record "$tmp/p1.txt" --registry "$REG"
check "latest: a version that isn't on the registry: exit 1, nothing moved" "[ $rc -eq 1 ] && [ \$(calls) -eq 0 ]"

# --- spent -----------------------------------------------------------------------------------
head="$(git -C "$root" rev-parse HEAD)"
cli_v="$(git -C "$root" show "$head:telflo-core/apps/cli/package.json" | jq -r .version)"
mcp_v="$(git -C "$root" show "$head:telflo-core/apps/mcp/package.json" | jq -r .version)"
run -- spent --commit nothex
check "spent: a commit that isn't 40 hex: refused (exit 2)" "[ $rc -eq 2 ]"
forget
run -- spent --commit "$head" --registry "$REG"
check "spent: neither on npm: nothing spent (exit 0)" "[ $rc -eq 0 ] && has '@telflo/cli@$cli_v: not on npm, nothing spent' && has '@telflo/mcp@$mcp_v: not on npm'"
document cli "{\"name\":\"@telflo/cli\",\"versions\":{\"0.0.0\":{},\"$cli_v\":{}},\"dist-tags\":{\"latest\":\"0.0.0\",\"next\":\"$cli_v\"}}"
document mcp "{\"name\":\"@telflo/mcp\",\"versions\":{\"$mcp_v\":{}},\"dist-tags\":{\"latest\":\"$mcp_v\"}}"
run -- spent --commit "$head" --registry "$REG"
check "spent: the CLI published to next only: spent, the deprecate command printed; the MCP server latest: nothing spent" \
  "[ $rc -eq 0 ] && has '@telflo/cli@$cli_v is on npm (dist-tags: next) and was never released' && has 'npm deprecate @telflo/cli@$cli_v' && has 'reuses $cli_v: leave it as it is' && has '@telflo/mcp@$mcp_v is @telflo/mcp'\''s latest'"
run -- spent --commit "$head" --registry "$DEAD"
check "spent: a registry that doesn't answer: exit 1, named" "[ $rc -eq 1 ] && has 'check @telflo/cli@$cli_v by hand'"

# --- pack (the real one) ---------------------------------------------------------------------
if [ -d "$root/telflo-core/node_modules" ] && command -v npm >/dev/null 2>&1; then
  run -- pack --out "$tmp/packed"
  check "pack: --out must exist (exit 2)" "[ $rc -eq 2 ]"
  mkdir -p "$tmp/packed"
  run -- pack --out "$tmp/packed"
  check "pack: telflo-cli-$cli_v.tgz and telflo-mcp-$mcp_v.tgz, their paths printed (exit 0)" \
    "[ $rc -eq 0 ] && [ -f $tmp/packed/telflo-cli-$cli_v.tgz ] && [ -f $tmp/packed/telflo-mcp-$mcp_v.tgz ] && has '$tmp/packed/telflo-cli-$cli_v.tgz'"
  run -- pack --out "$tmp/packed"
  check "pack again into the same folder: never overwritten (exit 1)" "[ $rc -eq 1 ] && has 'never overwritten'"
  run -- record --release "$tmp/packed" --out "$tmp/packed.txt"
  check "the packed tarballs make a record" "[ $rc -eq 0 ] && head -n 1 $tmp/packed.txt | grep -q '^@telflo/cli $cli_v sha512-'"
else
  skip "pack" "telflo-core has no node_modules (npm ci there)"
fi

echo
if [ "$failures" -eq 0 ]; then echo "ALL PASS ($skips skipped)"; else echo "$failures FAILURE(S)"; exit 1; fi
