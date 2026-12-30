// The evaluator is built on the OTTL of the catalog's default collector
// version, so this test fails when go.mod's pkg/ottl version isn't the one
// the catalog's default collector is built with, or its componenttest isn't
// the default's version. Change them together (catalog/README.md, "Adding a
// collector version").
//
// pkg/ottl left contrib's v0.x versions for its own v1.x ones after 0.163.0,
// so the collector version no longer names it: ottlForCollector holds, for
// each default the catalog has had since, the pkg/ottl version that
// collector's contrib requires (processor/transformprocessor/go.mod at
// contrib's v<version> tag).
//
// It reads go.mod's text: debug.ReadBuildInfo lists no dependencies in a
// test binary. Both files are required; a missing one fails, never skips.

package ottlassert

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// moduleRoot is services/ottl-evaluator, seen from this package's directory
// (go test runs a package's tests in its own directory).
var moduleRoot = filepath.Join("..", "..")

const ottlModule = `github\.com/open-telemetry/opentelemetry-collector-contrib/pkg/ottl`

const componenttestModule = `go\.opentelemetry\.io/collector/component/componenttest`

// ottlForCollector: a default collector version, and the pkg/ottl version its
// contrib requires. Before 0.164.0 pkg/ottl had the collector's version.
var ottlForCollector = map[string]string{
	"0.166.0": "v1.5.0",
}

// ottlVersionFor is the pkg/ottl version the collector version is built with.
func ottlVersionFor(collector string) (string, bool) {
	if v, ok := ottlForCollector[collector]; ok {
		return v, true
	}
	return "", false
}

var (
	// A require line, in a require block or on its own:
	//   github.com/open-telemetry/opentelemetry-collector-contrib/pkg/ottl v1.5.0
	ottlRequireLine = regexp.MustCompile(`(?m)^[ \t]*(?:require[ \t]+)?` + ottlModule + `[ \t]+(v\S+)[ \t]*(?://.*)?$`)
	// A replace directive would build another version than the one required.
	ottlReplaceLine = regexp.MustCompile(`(?m)^[ \t]*(?:replace[ \t]+)?` + ottlModule + `(?:[ \t]+v\S+)?[ \t]*=>`)
	moduleLine      = regexp.MustCompile(`(?m)^module[ \t]+(\S+)[ \t]*$`)
	// componenttest still has the collector's own version.
	componenttestRequireLine = regexp.MustCompile(`(?m)^[ \t]*(?:require[ \t]+)?` + componenttestModule + `[ \t]+(v\S+)[ \t]*(?://.*)?$`)
)

func TestOTTLVersionIsTheCatalogueDefault(t *testing.T) {
	goMod, err := os.ReadFile(filepath.Join(moduleRoot, "go.mod"))
	if err != nil {
		t.Fatalf("reading go.mod: %v", err)
	}
	if m := moduleLine.FindSubmatch(goMod); m == nil || string(m[1]) != "github.com/telflo/ottl-evaluator" {
		t.Fatalf("%s is not the evaluator's module root", moduleRoot)
	}
	if ottlReplaceLine.Match(goMod) {
		t.Fatalf("go.mod replaces pkg/ottl; the evaluator must build the version it requires")
	}
	requires := ottlRequireLine.FindAllSubmatch(goMod, -1)
	if len(requires) != 1 {
		t.Fatalf("go.mod should require pkg/ottl exactly once, found %d", len(requires))
	}
	ottlVersion := string(requires[0][1])

	catalogPath := filepath.Join(moduleRoot, "..", "..", "catalog", "distributions", "otelcol-contrib.json")
	raw, err := os.ReadFile(catalogPath)
	if err != nil {
		t.Fatalf("reading the catalogue: %v", err)
	}
	var catalog struct {
		Versions []struct {
			Version string `json:"version"`
			Default bool   `json:"default"`
		} `json:"versions"`
	}
	if err := json.Unmarshal(raw, &catalog); err != nil {
		t.Fatalf("parsing %s: %v", catalogPath, err)
	}
	var defaults []string
	for _, v := range catalog.Versions {
		if v.Default {
			defaults = append(defaults, v.Version)
		}
	}
	if len(defaults) != 1 {
		t.Fatalf("the catalogue should have exactly one default version, found %d: %v", len(defaults), defaults)
	}

	want, known := ottlVersionFor(defaults[0])
	if !known {
		t.Fatalf("the catalogue's default collector is %s, which ottlForCollector doesn't list: add the pkg/ottl version contrib's processor/transformprocessor/go.mod requires at v%s",
			defaults[0], defaults[0])
	}
	if ottlVersion != want {
		t.Fatalf("go.mod requires pkg/ottl %s, but the catalogue's default collector %s is built with %s: move pkg/ottl (and pdata, componenttest) to it",
			ottlVersion, defaults[0], want)
	}
	componenttest := componenttestRequireLine.FindAllSubmatch(goMod, -1)
	if len(componenttest) != 1 || string(componenttest[0][1]) != "v"+defaults[0] {
		t.Fatalf("go.mod should require componenttest v%s, the catalogue's default collector, exactly once", defaults[0])
	}
}
