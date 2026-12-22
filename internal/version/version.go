package version

import (
	"fmt"
	"runtime/debug"
	"strings"
)

// Populated at build time via -ldflags "-X harbor/internal/version.Version=...".
var (
	Version   = "dev"
	Commit    = ""
	BuildDate = ""
)

// Info describes the running Harbor binary build.
type Info struct {
	Version   string `json:"version"`
	Commit    string `json:"commit,omitempty"`
	BuildDate string `json:"buildDate,omitempty"`
}

// Current returns normalized build version metadata, falling back to Go VCS build info when available.
func Current() Info {
	ver := strings.TrimSpace(Version)
	if ver == "" {
		ver = "dev"
	}
	commit := strings.TrimSpace(Commit)
	buildDate := strings.TrimSpace(BuildDate)

	if commit == "" || buildDate == "" {
		if bi, ok := debug.ReadBuildInfo(); ok {
			for _, setting := range bi.Settings {
				switch setting.Key {
				case "vcs.revision":
					if commit == "" && setting.Value != "" {
						commit = setting.Value
						if len(commit) > 7 {
							commit = commit[:7]
						}
					}
				case "vcs.time":
					if buildDate == "" && setting.Value != "" {
						buildDate = setting.Value
					}
				}
			}
		}
	}

	return Info{
		Version:   ver,
		Commit:    commit,
		BuildDate: buildDate,
	}
}

// String returns a human-readable version banner for --version / -v.
func String() string {
	info := Current()
	var meta []string
	if info.Commit != "" {
		meta = append(meta, info.Commit)
	}
	if info.BuildDate != "" {
		meta = append(meta, info.BuildDate)
	}
	if len(meta) == 0 {
		return "harbor " + info.Version
	}
	return fmt.Sprintf("harbor %s (%s)", info.Version, strings.Join(meta, ", "))
}
