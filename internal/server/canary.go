package server

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"strings"
	"unicode"
	"unicode/utf8"

	"harbor/internal/model"
)

// hasCanaryPrefix checks if an assistant reply begins with the Harbor canary word
// (allowing harmless markdown formatting like **Harbor:** or [Harbor]), while
// avoiding false positives on identifiers like "HarborClient".
func hasCanaryPrefix(msg string) bool {
	s := strings.TrimSpace(msg)
	s = strings.TrimLeft(s, "*_`[>⚓•-\t ")
	s = strings.TrimSpace(s)
	if len(s) < len("harbor") {
		return false
	}
	if !strings.EqualFold(s[:len("harbor")], "harbor") {
		return false
	}
	if len(s) == len("harbor") {
		return true
	}
	next, _ := utf8.DecodeRuneInString(s[len("harbor"):])
	return !unicode.IsLetter(next) && !unicode.IsDigit(next)
}

func extractContentText(raw json.RawMessage) string {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return ""
	}
	if trimmed[0] == '"' {
		var str string
		if json.Unmarshal(trimmed, &str) == nil {
			return strings.TrimSpace(str)
		}
		return ""
	}
	if trimmed[0] == '[' {
		var blocks []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		}
		if json.Unmarshal(trimmed, &blocks) == nil {
			var parts []string
			for _, b := range blocks {
				if b.Type == "text" && strings.TrimSpace(b.Text) != "" {
					parts = append(parts, strings.TrimSpace(b.Text))
				}
			}
			return strings.Join(parts, "\n")
		}
	}
	return ""
}

func readLastAssistantText(path string) (string, bool) {
	p := model.ExpandHome(path)
	if strings.TrimSpace(p) == "" {
		return "", false
	}
	f, err := os.Open(p)
	if err != nil {
		return "", false
	}
	defer func() { _ = f.Close() }()

	const tailBytes = 128 * 1024
	if info, statErr := f.Stat(); statErr == nil && info.Size() > tailBytes {
		_, _ = f.Seek(info.Size()-tailBytes, io.SeekStart)
	}
	raw, err := io.ReadAll(f)
	if err != nil || len(raw) == 0 {
		return "", false
	}

	lines := bytes.Split(raw, []byte{'\n'})
	for i := len(lines) - 1; i >= 0; i-- {
		line := bytes.TrimSpace(lines[i])
		if len(line) == 0 {
			continue
		}
		var entry struct {
			Type    string          `json:"type"`
			Role    string          `json:"role"`
			Content json.RawMessage `json:"content"`
			Message *struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(line, &entry) != nil {
			continue
		}
		role := entry.Role
		content := entry.Content
		if entry.Message != nil {
			if entry.Message.Role != "" {
				role = entry.Message.Role
			}
			if len(entry.Message.Content) > 0 {
				content = entry.Message.Content
			}
		}
		if entry.Type != "assistant" && role != "assistant" {
			continue
		}
		if txt := extractContentText(content); txt != "" {
			return txt, true
		}
	}
	return "", false
}

func evaluateCanary(in model.HookEventInput) (present bool, evaluated bool) {
	if msg := strings.TrimSpace(in.LastAssistantMessage); msg != "" {
		return hasCanaryPrefix(msg), true
	}
	if txt, ok := readLastAssistantText(in.TranscriptPath); ok {
		return hasCanaryPrefix(txt), true
	}
	return false, false
}
