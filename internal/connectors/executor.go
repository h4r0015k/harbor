package connectors

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"

	"harbor/internal/model"
	"harbor/internal/secrets"
)

const (
	outboundTimeout  = 30 * time.Second
	maxOutputBytes   = 64 << 10
)

type OutboundRequest struct {
	HookID     string         `json:"hookId"`
	Action     string         `json:"action"`
	ExternalID string         `json:"externalId,omitempty"`
	Payload    map[string]any `json:"payload,omitempty"`
	Test       bool           `json:"test,omitempty"`
}

func resolveHookSecrets(vault *secrets.Vault, keys []string) (map[string]string, error) {
	out := make(map[string]string)
	if len(keys) == 0 {
		return out, nil
	}
	if vault == nil {
		return nil, fmt.Errorf("secrets vault unavailable")
	}
	if vault.IsLocked() {
		return nil, fmt.Errorf("unlock Harbor Secrets vault before running hook with secret keys (%w)", secrets.ErrVaultLocked)
	}
	entries := vault.List("")
	byKey := make(map[string]string, len(entries))
	for _, e := range entries {
		if _, exists := byKey[e.Key]; !exists {
			byKey[e.Key] = e.ID
		}
	}
	for _, rawKey := range keys {
		norm := secrets.NormalizeKey(rawKey)
		if norm == "" {
			continue
		}
		secretID, ok := byKey[norm]
		if !ok {
			return nil, fmt.Errorf("secret key %q not found in Harbor vault", norm)
		}
		val, err := vault.Reveal(secretID)
		if err != nil {
			return nil, fmt.Errorf("reveal secret %q: %w", norm, err)
		}
		out[norm] = val
	}
	return out, nil
}

func scrubOutput(vault *secrets.Vault, raw string, resolved map[string]string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	for _, v := range resolved {
		if v != "" && !secrets.IsPlainPublicURL(v) {
			text = strings.ReplaceAll(text, v, "[REDACTED]")
		}
	}
	if vault != nil {
		text = vault.Redact(text)
	}
	return text
}

func filterChildEnv(base []string, extra map[string]string) []string {
	out := make([]string, 0, len(base)+len(extra))
	for _, entry := range base {
		k, _, ok := strings.Cut(entry, "=")
		if ok && (k == "HARBOR_VAULT_KEY" || k == "HARBOR_TOKEN") {
			continue
		}
		out = append(out, entry)
	}
	for k, v := range extra {
		out = append(out, "HARBOR_SECRET_"+k+"="+v)
	}
	return out
}

// ExecuteOutbound delivers a payload through a registered CLI or HTTP hook,
// injecting configured vault secrets and redacting outputs.
func ExecuteOutbound(ctx context.Context, hook model.ConnectorHook, vault *secrets.Vault, req OutboundRequest) (string, int, error) {
	if hook.OutboundType == "" || hook.OutboundType == "none" {
		return "", 0, errors.New("hook has no outbound handler configured")
	}
	resolved, err := resolveHookSecrets(vault, hook.SecretKeys)
	if err != nil {
		return "", 0, err
	}

	req.HookID = hook.ID
	bodyBytes, err := json.Marshal(req)
	if err != nil {
		return "", 0, err
	}

	runCtx, cancel := context.WithTimeout(ctx, outboundTimeout)
	defer cancel()

	switch hook.OutboundType {
	case "cli":
		cmd := exec.CommandContext(runCtx, "sh", "-c", hook.OutboundTarget)
		if rawCwd := strings.TrimSpace(hook.DefaultCwd); rawCwd != "" {
			cwd := model.ExpandHome(rawCwd)
			if info, statErr := os.Stat(cwd); statErr == nil && info.IsDir() {
				cmd.Dir = cwd
			}
		}
		cmd.Env = filterChildEnv(os.Environ(), resolved)
		cmd.Stdin = bytes.NewReader(bodyBytes)
		var stdout, stderr bytes.Buffer
		cmd.Stdout = &limitedBuffer{buf: &stdout, max: maxOutputBytes}
		cmd.Stderr = &limitedBuffer{buf: &stderr, max: maxOutputBytes}
		runErr := cmd.Run()
		combined := strings.TrimSpace(stdout.String())
		errText := strings.TrimSpace(stderr.String())
		if runErr != nil {
			msg := errText
			if msg == "" {
				msg = combined
			}
			if msg == "" {
				msg = runErr.Error()
			}
			return scrubOutput(vault, combined, resolved), 1, errors.New(scrubOutput(vault, msg, resolved))
		}
		return scrubOutput(vault, combined, resolved), 0, nil

	case "http":
		for k, v := range resolved {
			if strings.ContainsAny(v, "\r\n") {
				return "", 0, fmt.Errorf("secret %q contains newline characters and cannot be sent as an HTTP header", k)
			}
		}
		httpReq, err := http.NewRequestWithContext(runCtx, http.MethodPost, hook.OutboundTarget, bytes.NewReader(bodyBytes))
		if err != nil {
			return "", 0, errors.New(scrubOutput(vault, err.Error(), resolved))
		}
		httpReq.Header.Set("Content-Type", "application/json")
		httpReq.Header.Set("X-Harbor-Hook-ID", hook.ID)
		for k, v := range resolved {
			httpReq.Header.Set("X-Harbor-Secret-"+strings.ReplaceAll(k, "_", "-"), v)
		}
		client := &http.Client{
			Timeout: outboundTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		}
		resp, err := client.Do(httpReq)
		if err != nil {
			return "", 0, errors.New(scrubOutput(vault, err.Error(), resolved))
		}
		defer resp.Body.Close()
		rawResp, _ := io.ReadAll(io.LimitReader(resp.Body, maxOutputBytes))
		clean := scrubOutput(vault, string(rawResp), resolved)
		if resp.StatusCode >= 300 {
			if clean == "" {
				clean = http.StatusText(resp.StatusCode)
			}
			return clean, resp.StatusCode, fmt.Errorf("HTTP %d: %s", resp.StatusCode, clean)
		}
		return clean, resp.StatusCode, nil

	default:
		return "", 0, fmt.Errorf("unsupported outbound type %q", hook.OutboundType)
	}
}

// TestOutbound verifies a hook's outbound handler with a dry-run test payload.
func TestOutbound(ctx context.Context, hook model.ConnectorHook, vault *secrets.Vault) model.ConnectorTestResult {
	start := time.Now()
	out, statusCode, err := ExecuteOutbound(ctx, hook, vault, OutboundRequest{
		Action: "test",
		Test:   true,
		Payload: map[string]any{
			"message": "Harbor hook connectivity test",
		},
	})
	res := model.ConnectorTestResult{
		OK:         err == nil,
		StatusCode: statusCode,
		Output:     out,
		DurationMs: time.Since(start).Milliseconds(),
	}
	if err != nil {
		res.Error = err.Error()
	}
	return res
}

type limitedBuffer struct {
	buf *bytes.Buffer
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	rem := l.max - l.buf.Len()
	if rem > 0 {
		chunk := p
		if len(chunk) > rem {
			chunk = chunk[:rem]
		}
		_, _ = l.buf.Write(chunk)
	}
	return len(p), nil
}
