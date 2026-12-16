package store

import (
	"crypto/rand"
	"encoding/hex"
	"maps"
	"slices"
	"strings"
	"unicode"

	"harbor/internal/model"
)

func slugify(value, fallback string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(value)) {
		if (r >= 'a' && r <= 'z') || unicode.IsDigit(r) {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash && b.Len() > 0 {
			b.WriteByte('-')
			prevDash = true
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return fallback
	}
	return out
}

func shortRand() string {
	var buf [4]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "00000000"
	}
	return hex.EncodeToString(buf[:])
}

func cloneTarget(t model.WorkspaceTarget) model.WorkspaceTarget {
	if t.PRNumber != nil {
		n := *t.PRNumber
		t.PRNumber = &n
	}
	return t
}

func cloneAgent(a model.Agent) model.Agent {
	targets := make([]model.WorkspaceTarget, len(a.Targets))
	for i, t := range a.Targets {
		targets[i] = cloneTarget(t)
	}
	a.Targets = targets
	if a.TouchedRepos != nil {
		cp := make(map[string]model.SessionRepoTouch, len(a.TouchedRepos))
		for k, v := range a.TouchedRepos {
			cp[k] = model.SessionRepoTouch{
				Files:      slices.Clone(v.Files),
				AllFiles:   v.AllFiles,
				MustReview: maps.Clone(v.MustReview),
			}
		}
		a.TouchedRepos = cp
	}
	return a
}

func cloneAgents(list []model.Agent) []model.Agent {
	out := make([]model.Agent, len(list))
	for i, a := range list {
		out[i] = cloneAgent(a)
	}
	return out
}

func cloneDiffFiles(files []model.DiffFile) []model.DiffFile {
	if len(files) == 0 {
		return []model.DiffFile{}
	}
	out := make([]model.DiffFile, len(files))
	for i, f := range files {
		hunks := make([]model.DiffHunk, len(f.Hunks))
		for j, h := range f.Hunks {
			lines := make([]model.DiffLine, len(h.Lines))
			for k, l := range h.Lines {
				if l.OldLine != nil {
					v := *l.OldLine
					l.OldLine = &v
				}
				if l.NewLine != nil {
					v := *l.NewLine
					l.NewLine = &v
				}
				lines[k] = l
			}
			h.Lines = lines
			hunks[j] = h
		}
		f.Hunks = hunks
		out[i] = f
	}
	return out
}

func clonePlan(p model.AgentPlan) model.AgentPlan {
	p.Questions = slices.Clone(p.Questions)
	if p.Questions == nil {
		p.Questions = []string{}
	}
	if p.DecisionOptions != nil {
		opts := make([]model.PlanDecisionOption, len(p.DecisionOptions))
		for i, o := range p.DecisionOptions {
			o.Options = slices.Clone(o.Options)
			opts[i] = o
		}
		p.DecisionOptions = opts
	}
	p.Risks = slices.Clone(p.Risks)
	if p.Risks == nil {
		p.Risks = []string{}
	}
	p.Verification = slices.Clone(p.Verification)
	steps := make([]model.PlanStep, len(p.Steps))
	for i, st := range p.Steps {
		if st.Files != nil {
			files := make([]model.PlanStepFile, len(st.Files))
			for j, f := range st.Files {
				if f.LineNumber != nil {
					v := *f.LineNumber
					f.LineNumber = &v
				}
				files[j] = f
			}
			st.Files = files
		}
		steps[i] = st
	}
	p.Steps = steps
	return p
}

func cloneIssues(list []model.ReviewIssue) []model.ReviewIssue {
	if len(list) == 0 {
		return []model.ReviewIssue{}
	}
	return slices.Clone(list)
}

func cloneTests(list []model.TestCase) []model.TestCase {
	if len(list) == 0 {
		return []model.TestCase{}
	}
	out := make([]model.TestCase, len(list))
	for i, tc := range list {
		tc.Steps = slices.Clone(tc.Steps)
		out[i] = tc
	}
	return out
}

func clonePRs(list []model.PullRequest) []model.PullRequest {
	if len(list) == 0 {
		return []model.PullRequest{}
	}
	out := make([]model.PullRequest, len(list))
	for i, pr := range list {
		pr.ApprovedBy = slices.Clone(pr.ApprovedBy)
		pr.ChangesRequestedBy = slices.Clone(pr.ChangesRequestedBy)
		pr.Checks = slices.Clone(pr.Checks)
		if pr.Checks == nil {
			pr.Checks = []model.CICheck{}
		}
		pr.Threads = slices.Clone(pr.Threads)
		if pr.Threads == nil {
			pr.Threads = []model.PRThread{}
		}
		for j := range pr.Threads {
			pr.Threads[j].Replies = slices.Clone(pr.Threads[j].Replies)
		}
		out[i] = pr
	}
	return out
}
