package version

import (
	"strings"
	"testing"
)

func TestCurrentAndString(t *testing.T) {
	origVer, origCommit, origDate := Version, Commit, BuildDate
	t.Cleanup(func() {
		Version = origVer
		Commit = origCommit
		BuildDate = origDate
	})

	Version = ""
	Commit = ""
	BuildDate = ""
	info := Current()
	if info.Version != "dev" {
		t.Fatalf("expected default Version \"dev\", got %q", info.Version)
	}

	Version = "v0.1.0"
	Commit = "abc1234"
	BuildDate = "2026-12-22T00:00:00Z"

	got := Current()
	if got.Version != "v0.1.0" || got.Commit != "abc1234" || got.BuildDate != "2026-12-22T00:00:00Z" {
		t.Fatalf("unexpected Current(): %+v", got)
	}
	str := String()
	if str != "harbor v0.1.0 (abc1234, 2026-12-22T00:00:00Z)" {
		t.Fatalf("unexpected String(): %q", str)
	}

	BuildDate = ""
	if s := String(); !strings.Contains(s, "harbor v0.1.0 (abc1234)") {
		t.Fatalf("unexpected String() without buildDate: %q", s)
	}
}
