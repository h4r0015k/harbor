package server

import (
	"fmt"
	"strings"
	"unicode"

	"harbor/internal/model"
)

const (
	maxParsedSummaryChars = 240
	maxParsedSteps        = 24
)

// parseMarkdownPlan converts a markdown plan (from Claude Code Plan Mode)
// into concise, structured pointers for Harbor's Plan tab.
func parseMarkdownPlan(raw string) (model.AgentPlan, bool) {
	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")

	title := "Implementation Plan"
	var summaryParts []string
	var questions []string
	var risks []string
	var steps []model.PlanStep
	var verification []model.PlanVerificationItem

	inCodeBlock := false
	seenHeadingOrList := false
	section := "general" // general | steps | questions | risks | verification | ignore
	var currentStepIdx = -1

	addStep := func(stepTitle, detail string) {
		if len(steps) >= maxParsedSteps {
			return
		}
		t := strings.TrimSpace(stepTitle)
		d := strings.TrimSpace(detail)
		if t == "" {
			return
		}
		if d == "" {
			d = t
		}
		steps = append(steps, model.PlanStep{
			ID:     fmt.Sprintf("step-%d", len(steps)+1),
			Title:  trimPointerText(t, 120),
			Detail: trimPointerText(d, 220),
			Status: "pending",
		})
		currentStepIdx = len(steps) - 1
	}

	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if strings.HasPrefix(line, "```") {
			inCodeBlock = !inCodeBlock
			continue
		}
		if inCodeBlock {
			continue
		}

		if strings.HasPrefix(line, "# ") && title == "Implementation Plan" {
			seenHeadingOrList = true
			if t := cleanMarkdownInline(strings.TrimPrefix(line, "# ")); t != "" {
				title = t
			}
			continue
		}

		if strings.HasPrefix(line, "## ") || strings.HasPrefix(line, "### ") {
			seenHeadingOrList = true
			currentStepIdx = -1
			level3 := strings.HasPrefix(line, "### ")
			heading := strings.TrimSpace(strings.TrimLeft(line, "#"))
			heading = cleanMarkdownInline(heading)
			lower := strings.ToLower(heading)

			switch {
			case containsAny(lower, "question", "open", "clarif", "decision"):
				section = "questions"
			case containsAny(lower, "risk", "caveat", "gotcha", "pitfall"):
				section = "risks"
			case containsAny(lower, "verif", "testing", "test plan"):
				section = "verification"
			case containsAny(lower, "overview", "context", "summary", "goal"):
				section = "general"
			case !level3 && (lower == "steps" || lower == "plan" || lower == "implementation" || lower == "implementation steps" || lower == "changes" || lower == "tasks" || lower == "approach"):
				section = "steps"
			default:
				section = "steps"
				addStep(stripStepPrefix(heading), "")
			}
			continue
		}

		if bullet, ok := parseMarkdownListItem(rawLine); ok {
			seenHeadingOrList = true
			clean := cleanMarkdownInline(bullet)
			if clean == "" {
				continue
			}
			switch section {
			case "questions":
				questions = appendUnique(questions, trimPointerText(clean, 200))
			case "risks":
				risks = appendUnique(risks, trimPointerText(clean, 200))
			case "verification":
				cmd := extractBacktickCommand(bullet)
				verification = append(verification, model.PlanVerificationItem{
					ID:      fmt.Sprintf("verify-%d", len(verification)+1),
					Label:   trimPointerText(clean, 200),
					Command: trimPointerText(cmd, 200),
					Status:  "pending",
				})
			default:
				if currentStepIdx >= 0 && isIndentedListItem(rawLine) {
					if steps[currentStepIdx].Detail == steps[currentStepIdx].Title {
						steps[currentStepIdx].Detail = trimPointerText(clean, 220)
					}
					continue
				}
				stepTitle, stepDetail := splitPointerTitleDetail(clean)
				addStep(stepTitle, stepDetail)
			}
			continue
		}

		if line == "" {
			continue
		}

		clean := cleanMarkdownInline(line)
		if clean == "" {
			continue
		}
		if !seenHeadingOrList && len(summaryParts) < 2 {
			summaryParts = append(summaryParts, clean)
		} else if section == "steps" && currentStepIdx >= 0 {
			if steps[currentStepIdx].Detail == steps[currentStepIdx].Title {
				steps[currentStepIdx].Detail = trimPointerText(clean, 220)
			}
		} else if section == "general" && len(summaryParts) < 2 && len(steps) == 0 {
			summaryParts = append(summaryParts, clean)
		}
	}

	if len(steps) == 0 {
		return model.AgentPlan{}, false
	}

	summary := strings.Join(summaryParts, " ")
	if summary == "" {
		summary = fmt.Sprintf("%d step pointers extracted from plan.", len(steps))
	}
	summary = trimPointerText(summary, maxParsedSummaryChars)

	if questions == nil {
		questions = []string{}
	}
	if risks == nil {
		risks = []string{}
	}

	return model.AgentPlan{
		Title:        trimPointerText(title, 120),
		Summary:      summary,
		Status:       model.PlanStatusDraft,
		Questions:    questions,
		Risks:        risks,
		Steps:        steps,
		Verification: verification,
	}, true
}

func extractBacktickCommand(raw string) string {
	start := strings.IndexByte(raw, '`')
	if start == -1 {
		return ""
	}
	rest := raw[start+1:]
	end := strings.IndexByte(rest, '`')
	if end <= 0 {
		return ""
	}
	candidate := strings.TrimSpace(rest[:end])
	if !strings.ContainsAny(candidate, " /_-") {
		return ""
	}
	return candidate
}

func containsAny(haystack string, needles ...string) bool {
	for _, n := range needles {
		if strings.Contains(haystack, n) {
			return true
		}
	}
	return false
}

func stripStepPrefix(heading string) string {
	trimmed := strings.TrimSpace(heading)
	lower := strings.ToLower(trimmed)
	for _, p := range []string{"step ", "phase "} {
		if strings.HasPrefix(lower, p) {
			if colon := strings.IndexByte(trimmed, ':'); colon != -1 && colon < 14 {
				return strings.TrimSpace(trimmed[colon+1:])
			}
		}
	}
	for i := 0; i < len(trimmed) && i < 4; i++ {
		if unicode.IsDigit(rune(trimmed[i])) {
			continue
		}
		if (trimmed[i] == '.' || trimmed[i] == ')') && i > 0 {
			return strings.TrimSpace(trimmed[i+1:])
		}
		break
	}
	return trimmed
}

func isIndentedListItem(rawLine string) bool {
	return strings.HasPrefix(rawLine, "  ") || strings.HasPrefix(rawLine, "\t")
}

func parseMarkdownListItem(rawLine string) (string, bool) {
	trimmed := strings.TrimLeft(rawLine, " \t")
	for _, prefix := range []string{"- [ ] ", "- [x] ", "- [X] ", "- ", "* "} {
		if strings.HasPrefix(trimmed, prefix) {
			return strings.TrimSpace(strings.TrimPrefix(trimmed, prefix)), true
		}
	}
	// Numbered list: "1. text" or "1) text"
	i := 0
	for i < len(trimmed) && i < 3 && unicode.IsDigit(rune(trimmed[i])) {
		i++
	}
	if i > 0 && i+1 < len(trimmed) && (trimmed[i] == '.' || trimmed[i] == ')') && trimmed[i+1] == ' ' {
		return strings.TrimSpace(trimmed[i+2:]), true
	}
	return "", false
}

func splitPointerTitleDetail(text string) (string, string) {
	for _, sep := range []string{" — ", " - ", ": "} {
		if idx := strings.Index(text, sep); idx > 2 && idx < 90 {
			return strings.TrimSpace(text[:idx]), strings.TrimSpace(text[idx+len(sep):])
		}
	}
	if len(text) > 72 {
		if dot := strings.Index(text, ". "); dot > 8 && dot < 90 {
			return strings.TrimSpace(text[:dot]), strings.TrimSpace(text[dot+2:])
		}
	}
	return text, text
}

func cleanMarkdownInline(s string) string {
	s = strings.ReplaceAll(s, "**", "")
	s = strings.ReplaceAll(s, "`", "")
	s = strings.Join(strings.Fields(strings.TrimSpace(s)), " ")
	return s
}

func trimPointerText(s string, maxLen int) string {
	s = strings.TrimSpace(s)
	if len(s) <= maxLen || maxLen < 4 {
		return s
	}
	return strings.TrimSpace(s[:maxLen-1]) + "…"
}

func appendUnique(list []string, item string) []string {
	for _, existing := range list {
		if existing == item {
			return list
		}
	}
	return append(list, item)
}
