package mcp

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"harbor/internal/events"
	"harbor/internal/model"
	"harbor/internal/secrets"
)

const maxSecretAuditEntries = 200

func (h *Handler) recordSecretAudit(agent model.Agent, tool string, keys []string, outcome, mode, reason string) {
	var rnd [6]byte
	_, _ = rand.Read(rnd[:])
	cleanKeys := make([]string, 0, len(keys))
	for _, k := range keys {
		if trimmed := strings.TrimSpace(k); trimmed != "" {
			cleanKeys = append(cleanKeys, trimmed)
		}
	}
	entry := model.SecretAuditEntry{
		ID:        "aud-" + hex.EncodeToString(rnd[:]),
		At:        time.Now().UTC().Format(time.RFC3339Nano),
		AgentID:   agent.ID,
		AgentName: agent.Name,
		Tool:      tool,
		Keys:      cleanKeys,
		Outcome:   outcome,
		Mode:      mode,
		Reason:    reason,
	}

	h.auditMu.Lock()
	h.auditLog = append(h.auditLog, entry)
	if len(h.auditLog) > maxSecretAuditEntries {
		h.auditLog = append([]model.SecretAuditEntry(nil), h.auditLog[len(h.auditLog)-maxSecretAuditEntries:]...)
	}
	h.auditMu.Unlock()

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "secrets.audit.updated",
			AgentID: agent.ID,
		})
	}
}

// ListSecretAudit returns recent secret access decisions sorted newest-first without secret values.
func (h *Handler) ListSecretAudit() []model.SecretAuditEntry {
	h.auditMu.Lock()
	defer h.auditMu.Unlock()

	out := make([]model.SecretAuditEntry, 0, len(h.auditLog))
	for i := len(h.auditLog) - 1; i >= 0; i-- {
		e := h.auditLog[i]
		e.Keys = append([]string(nil), e.Keys...)
		out = append(out, e)
	}
	return out
}

func (h *Handler) toolListSecrets(rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
	}
	if h.vault.IsLocked() {
		return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", true
	}
	var args struct {
		Env string `json:"env"`
	}
	if len(strings.TrimSpace(string(rawArgs))) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return fmt.Sprintf("invalid arguments: %v", err), true
		}
	}

	entries := h.vault.List(args.Env)
	type secretMeta struct {
		Key             string `json:"key"`
		Env             string `json:"env"`
		URL             string `json:"url,omitempty"`
		Username        string `json:"username,omitempty"`
		Description     string `json:"description,omitempty"`
		AllowMCP        bool   `json:"allowMcp"`
		RequireApproval bool   `json:"requireApproval,omitempty"`
		ProxyOnly       bool   `json:"proxyOnly,omitempty"`
		Mode            string `json:"mode,omitempty"`
		ValueKind       string `json:"valueKind,omitempty"`
		LastUsedAt      string `json:"lastUsedAt,omitempty"`
		LastUsedBy      string `json:"lastUsedBy,omitempty"`
	}
	items := make([]secretMeta, 0, len(entries))
	for _, e := range entries {
		mode := "direct"
		if e.ProxyOnly && secrets.IsValidHTTPURL(e.URL) {
			mode = "proxy"
		} else if e.ProxyOnly {
			mode = "script"
		}
		items = append(items, secretMeta{
			Key:             e.Key,
			Env:             e.Env,
			URL:             e.URL,
			Username:        e.Username,
			Description:     e.Description,
			AllowMCP:        e.AllowMCP,
			RequireApproval: e.RequireApproval,
			ProxyOnly:       e.ProxyOnly,
			Mode:            mode,
			ValueKind:       e.ValueKind,
			LastUsedAt:      e.LastUsedAt,
			LastUsedBy:      e.LastUsedBy,
		})
	}
	b, err := json.MarshalIndent(map[string]any{
		"secrets": items,
	}, "", "  ")
	if err != nil {
		return fmt.Sprintf("failed to encode secrets list: %v", err), true
	}
	return string(b), false
}

// ListPendingApprovals returns currently waiting MCP secret approval requests sorted newest-last.
func (h *Handler) ListPendingApprovals() []model.SecretApprovalRequest {
	h.approvalMu.Lock()
	defer h.approvalMu.Unlock()

	out := make([]model.SecretApprovalRequest, 0, len(h.pendingApprovals))
	for _, pa := range h.pendingApprovals {
		out = append(out, pa.req)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt < out[j].CreatedAt
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func secretGrantKey(tool, key string) string {
	return tool + ":" + key
}

// ClearAllSecretSessionState revokes all per-session MCP grants and denies any queued approval prompts.
func (h *Handler) ClearAllSecretSessionState() {
	h.approvalMu.Lock()
	h.sessionGrants = make(map[string]map[string]bool)
	pending := make([]*pendingApproval, 0, len(h.pendingApprovals))
	for id, pa := range h.pendingApprovals {
		pending = append(pending, pa)
		delete(h.pendingApprovals, id)
	}
	h.approvalMu.Unlock()

	for _, pa := range pending {
		select {
		case pa.ch <- ApprovalDeny:
		default:
		}
		if h.broker != nil {
			h.broker.Publish(events.Event{
				Type:    "secret.approval.resolved",
				AgentID: pa.req.AgentID,
				Payload: map[string]any{
					"id":       pa.req.ID,
					"decision": ApprovalDeny,
				},
			})
		}
	}
}

// ClearAgentSecretGrants revokes session grants and denies queued approvals for a single agent.
func (h *Handler) ClearAgentSecretGrants(agentID string) {
	h.approvalMu.Lock()
	delete(h.sessionGrants, agentID)
	var pending []*pendingApproval
	for id, pa := range h.pendingApprovals {
		if pa.req.AgentID == agentID {
			pending = append(pending, pa)
			delete(h.pendingApprovals, id)
		}
	}
	h.approvalMu.Unlock()

	for _, pa := range pending {
		select {
		case pa.ch <- ApprovalDeny:
		default:
		}
		if h.broker != nil {
			h.broker.Publish(events.Event{
				Type:    "secret.approval.resolved",
				AgentID: pa.req.AgentID,
				Payload: map[string]any{
					"id":       pa.req.ID,
					"decision": ApprovalDeny,
				},
			})
		}
	}
}

// RevokeSecretKeyGrants clears cached session grants for a secret key after value/policy rotation or deletion.
func (h *Handler) RevokeSecretKeyGrants(key string) {
	if strings.TrimSpace(key) == "" {
		return
	}
	suffix := ":" + key
	h.approvalMu.Lock()
	for agentID, grants := range h.sessionGrants {
		for gk := range grants {
			if strings.HasSuffix(gk, suffix) {
				delete(grants, gk)
			}
		}
		if len(grants) == 0 {
			delete(h.sessionGrants, agentID)
		}
	}
	h.approvalMu.Unlock()
}

// ResolveApproval delivers a user's allow/deny decision to a waiting MCP secret call.
func (h *Handler) ResolveApproval(id, decision string) (model.SecretApprovalRequest, bool) {
	switch decision {
	case ApprovalAllowOnce, ApprovalAllowSession, ApprovalDeny:
	default:
		return model.SecretApprovalRequest{}, false
	}

	var siblingResolved []*pendingApproval
	h.approvalMu.Lock()
	pa, ok := h.pendingApprovals[id]
	if ok {
		delete(h.pendingApprovals, id)
		if decision == ApprovalAllowSession {
			if h.sessionGrants[pa.req.AgentID] == nil {
				h.sessionGrants[pa.req.AgentID] = make(map[string]bool)
			}
			for _, k := range pa.req.SecretKeys {
				h.sessionGrants[pa.req.AgentID][secretGrantKey(pa.req.Tool, k)] = true
			}
			grants := h.sessionGrants[pa.req.AgentID]
			for sibID, sib := range h.pendingApprovals {
				if sib.req.AgentID != pa.req.AgentID || sib.req.Tool != pa.req.Tool {
					continue
				}
				allGranted := true
				for _, sk := range sib.req.SecretKeys {
					if !grants[secretGrantKey(sib.req.Tool, sk)] {
						allGranted = false
						break
					}
				}
				if allGranted {
					siblingResolved = append(siblingResolved, sib)
					delete(h.pendingApprovals, sibID)
				}
			}
		}
	}
	h.approvalMu.Unlock()

	if !ok {
		return model.SecretApprovalRequest{}, false
	}

	select {
	case pa.ch <- decision:
	default:
	}

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "secret.approval.resolved",
			AgentID: pa.req.AgentID,
			Payload: map[string]any{
				"id":       id,
				"decision": decision,
			},
		})
	}
	for _, sib := range siblingResolved {
		select {
		case sib.ch <- ApprovalAllowSession:
		default:
		}
		if h.broker != nil {
			h.broker.Publish(events.Event{
				Type:    "secret.approval.resolved",
				AgentID: sib.req.AgentID,
				Payload: map[string]any{
					"id":       sib.req.ID,
					"decision": ApprovalAllowSession,
				},
			})
		}
	}
	return pa.req, true
}

func (h *Handler) requestSecretApproval(ctx context.Context, agent model.Agent, tool string, keys []string, command string) (string, bool) {
	needs, err := h.vault.CheckMCPApproval(keys, tool == "harbor_get_secret")
	if err != nil {
		var reason string
		switch {
		case errors.Is(err, secrets.ErrVaultLocked):
			reason = "vault locked"
			h.recordSecretAudit(agent, tool, keys, "blocked", "", reason)
			return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", false
		case errors.Is(err, secrets.ErrProxyOnly):
			reason = "proxy/script-only secret"
			h.recordSecretAudit(agent, tool, keys, "blocked", "", reason)
			return fmt.Sprintf("%s is restricted to Proxy/script-only mode; use harbor_run_with_secrets instead of harbor_get_secret.", strings.Join(keys, ", ")), false
		case errors.Is(err, secrets.ErrMCPDenied):
			reason = "mcp disabled"
			h.recordSecretAudit(agent, tool, keys, "blocked", "", reason)
			return fmt.Sprintf("%v; enable 'MCP On' in Harbor Secrets to share it.", err), false
		case errors.Is(err, secrets.ErrNotFound):
			reason = "not found"
			h.recordSecretAudit(agent, tool, keys, "blocked", "", reason)
			return fmt.Sprintf("%v in Harbor Secrets", err), false
		default:
			h.recordSecretAudit(agent, tool, keys, "blocked", "", "policy error")
			return fmt.Sprintf("failed to check secret policy: %v", err), false
		}
	}
	if len(needs) == 0 {
		return "", true
	}

	var rnd [6]byte
	_, _ = rand.Read(rnd[:])
	reqID := "apr-" + hex.EncodeToString(rnd[:])

	h.approvalMu.Lock()
	grants := h.sessionGrants[agent.ID]
	var ungranted []string
	for _, k := range needs {
		if !grants[secretGrantKey(tool, k)] {
			ungranted = append(ungranted, k)
		}
	}
	if len(ungranted) == 0 {
		h.approvalMu.Unlock()
		return "", true
	}

	timeout := h.approvalTimeout
	if timeout <= 0 {
		timeout = 120 * time.Second
	}

	req := model.SecretApprovalRequest{
		ID:         reqID,
		AgentID:    agent.ID,
		AgentName:  agent.Name,
		Tool:       tool,
		SecretKeys: ungranted,
		Command:    strings.TrimSpace(command),
		CreatedAt:  time.Now().UTC().Format(time.RFC3339Nano),
	}
	pa := &pendingApproval{
		req: req,
		ch:  make(chan string, 1),
	}
	h.pendingApprovals[reqID] = pa
	h.approvalMu.Unlock()

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "secret.approval.requested",
			AgentID: agent.ID,
			Payload: req,
		})
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case decision := <-pa.ch:
		switch decision {
		case ApprovalAllowSession:
			h.approvalMu.Lock()
			if h.sessionGrants[agent.ID] == nil {
				h.sessionGrants[agent.ID] = make(map[string]bool)
			}
			for _, k := range ungranted {
				h.sessionGrants[agent.ID][secretGrantKey(tool, k)] = true
			}
			h.approvalMu.Unlock()
			return "", true
		case ApprovalAllowOnce:
			return "", true
		default:
			h.recordSecretAudit(agent, tool, ungranted, "denied", "", "denied by user")
			return fmt.Sprintf("Secret access denied by user for %s.", strings.Join(ungranted, ", ")), false
		}
	case <-ctx.Done():
		h.cleanupTimedOutApproval(reqID, agent.ID, "cancelled")
		h.recordSecretAudit(agent, tool, ungranted, "denied", "", "request cancelled")
		return "Secret approval request cancelled.", false
	case <-timer.C:
		h.cleanupTimedOutApproval(reqID, agent.ID, "timeout")
		h.recordSecretAudit(agent, tool, ungranted, "denied", "", "approval timed out")
		return fmt.Sprintf("Secret approval timed out after %s waiting for user confirmation in Harbor.", timeout), false
	}
}

func (h *Handler) cleanupTimedOutApproval(id, agentID, reason string) {
	h.approvalMu.Lock()
	_, existed := h.pendingApprovals[id]
	if existed {
		delete(h.pendingApprovals, id)
	}
	h.approvalMu.Unlock()

	if existed && h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "secret.approval.resolved",
			AgentID: agentID,
			Payload: map[string]any{
				"id":       id,
				"decision": reason,
			},
		})
	}
}

func (h *Handler) toolGetSecret(ctx context.Context, agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
	}
	var args struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}

	if errMsg, ok := h.requestSecretApproval(ctx, agent, "harbor_get_secret", []string{args.Key}, ""); !ok {
		return errMsg, true
	}

	val, meta, err := h.vault.GetForMCP(args.Key, agent.Name)
	if err != nil {
		switch {
		case errors.Is(err, secrets.ErrVaultLocked):
			h.recordSecretAudit(agent, "harbor_get_secret", []string{args.Key}, "blocked", "", "vault locked")
			return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", true
		case errors.Is(err, secrets.ErrProxyOnly):
			h.recordSecretAudit(agent, "harbor_get_secret", []string{meta.Key}, "blocked", "", "proxy/script-only secret")
			return fmt.Sprintf("%s is restricted to Proxy/script-only mode; use harbor_run_with_secrets instead of harbor_get_secret.", meta.Key), true
		case errors.Is(err, secrets.ErrMCPDenied):
			h.recordSecretAudit(agent, "harbor_get_secret", []string{meta.Key}, "blocked", "", "mcp disabled")
			return fmt.Sprintf("MCP access is disabled for %s; enable 'MCP On' in Harbor Secrets to share it.", meta.Key), true
		case errors.Is(err, secrets.ErrNotFound):
			h.recordSecretAudit(agent, "harbor_get_secret", []string{args.Key}, "blocked", "", "not found")
			return fmt.Sprintf("secret %q not found in Harbor Secrets", args.Key), true
		default:
			h.recordSecretAudit(agent, "harbor_get_secret", []string{args.Key}, "blocked", "", "vault error")
			return fmt.Sprintf("failed to get secret: %v", err), true
		}
	}

	h.recordSecretAudit(agent, "harbor_get_secret", []string{meta.Key}, "allowed", "raw", "")

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type: "secrets.updated",
		})
		h.broker.Publish(events.Event{
			Type:    "secret.accessed",
			AgentID: agent.ID,
			Payload: map[string]any{
				"key":       meta.Key,
				"env":       meta.Env,
				"agentId":   agent.ID,
				"agentName": agent.Name,
				"tool":      "harbor_get_secret",
				"at":        time.Now().UTC().Format(time.RFC3339),
			},
		})
	}

	resp := map[string]string{
		"key":     meta.Key,
		"env":     meta.Env,
		"value":   val,
		"warning": "Do not echo, print, or quote this secret value in terminal output, chat replies, test evidence, or comments; refer to it only by key name. Prefer harbor_run_with_secrets for shell/curl commands.",
	}
	if meta.URL != "" {
		resp["url"] = meta.URL
	}
	if meta.Username != "" {
		resp["username"] = meta.Username
	}
	b, err := json.MarshalIndent(resp, "", "  ")
	if err != nil {
		return fmt.Sprintf("failed to encode secret: %v", err), true
	}
	return string(b), false
}

type cappedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.limit <= 0 {
		return len(p), nil
	}
	remain := c.limit - c.buf.Len()
	if remain > 0 {
		if len(p) <= remain {
			_, _ = c.buf.Write(p)
		} else {
			_, _ = c.buf.Write(p[:remain])
			c.truncated = true
		}
	} else {
		c.truncated = true
	}
	return len(p), nil
}

func (c *cappedBuffer) String() string {
	s := c.buf.String()
	if c.truncated {
		s += "\n... (output truncated)"
	}
	return s
}

func scrubInjectedOutput(text string, vault *secrets.Vault, envVars map[string]string, entries []model.SecretEntry, extraSecrets ...string) string {
	out := vault.Redact(text)
	type pair struct {
		key string
		val string
	}
	pairs := make([]pair, 0, len(entries)+len(extraSecrets))
	for _, entry := range entries {
		val := envVars[entry.Key]
		if len(val) < 4 {
			continue
		}
		if secrets.IsPlainPublicURL(val) {
			continue
		}
		pairs = append(pairs, pair{key: entry.Key, val: val})
	}
	for _, tok := range extraSecrets {
		if len(tok) >= 6 {
			pairs = append(pairs, pair{key: "HARBOR_PROXY_TOKEN", val: tok})
		}
	}
	sort.Slice(pairs, func(i, j int) bool {
		if len(pairs[i].val) != len(pairs[j].val) {
			return len(pairs[i].val) > len(pairs[j].val)
		}
		return pairs[i].key < pairs[j].key
	})
	for _, p := range pairs {
		if strings.Contains(out, p.val) {
			out = strings.ReplaceAll(out, p.val, "[REDACTED:"+p.key+"]")
		}
	}
	return out
}

func (h *Handler) toolRunWithSecrets(ctx context.Context, agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
	}
	var args struct {
		SecretKeys     []string `json:"secretKeys"`
		Command        string   `json:"command"`
		Cwd            string   `json:"cwd"`
		TimeoutSeconds int      `json:"timeoutSeconds"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}
	command := strings.TrimSpace(args.Command)
	if command == "" {
		return "command is required", true
	}

	cwd := model.ExpandHome(strings.TrimSpace(args.Cwd))
	if cwd == "" {
		cwd = agent.Cwd
	} else if !filepath.IsAbs(cwd) && agent.Cwd != "" {
		cwd = filepath.Join(agent.Cwd, cwd)
	}
	if cwd != "" {
		info, err := os.Stat(cwd)
		if err != nil || !info.IsDir() {
			return fmt.Sprintf("invalid working directory %q", cwd), true
		}
	}

	if errMsg, ok := h.requestSecretApproval(ctx, agent, "harbor_run_with_secrets", args.SecretKeys, command); !ok {
		return errMsg, true
	}

	envVars, entries, err := h.vault.ResolveForMCP(args.SecretKeys, agent.Name)
	if err != nil {
		switch {
		case errors.Is(err, secrets.ErrVaultLocked):
			h.recordSecretAudit(agent, "harbor_run_with_secrets", args.SecretKeys, "blocked", "", "vault locked")
			return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", true
		case errors.Is(err, secrets.ErrMCPDenied):
			keyName := ""
			if len(entries) > 0 {
				keyName = entries[0].Key
			}
			h.recordSecretAudit(agent, "harbor_run_with_secrets", args.SecretKeys, "blocked", "", "mcp disabled")
			return fmt.Sprintf("MCP access is disabled for %s; enable 'MCP On' in Harbor Secrets to share it.", keyName), true
		case errors.Is(err, secrets.ErrNotFound):
			h.recordSecretAudit(agent, "harbor_run_with_secrets", args.SecretKeys, "blocked", "", "not found")
			return fmt.Sprintf("%v in Harbor Secrets", err), true
		default:
			h.recordSecretAudit(agent, "harbor_run_with_secrets", args.SecretKeys, "blocked", "", "vault error")
			return fmt.Sprintf("failed to resolve secrets: %v", err), true
		}
	}

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type: "secrets.updated",
		})
	}

	childEnvVars := make(map[string]string, len(envVars)+16)
	for k, v := range envVars {
		childEnvVars[k] = v
	}

	var proxy *secrets.SecretProxy
	var proxiedKeys []string
	var proxyToken string
	needsProxy := false
	for _, entry := range entries {
		if entry.ProxyOnly && secrets.IsValidHTTPURL(entry.URL) {
			needsProxy = true
			break
		}
	}
	if needsProxy {
		var placeholders map[string]string
		proxy, placeholders, err = secrets.StartSecretProxy(entries, envVars)
		if err != nil {
			return fmt.Sprintf("failed to start secret proxy: %v", err), true
		}
		defer proxy.Close()
		proxyToken = proxy.ProxyToken()
		for k, ph := range placeholders {
			childEnvVars[k] = ph
			proxiedKeys = append(proxiedKeys, k)
		}
		sort.Strings(proxiedKeys)
		for k, v := range proxy.EnvOverrides() {
			childEnvVars[k] = v
		}
	}

	timeoutSec := args.TimeoutSeconds
	if timeoutSec <= 0 {
		timeoutSec = 30
	} else if timeoutSec > 120 {
		timeoutSec = 120
	}

	execCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec)*time.Second)
	defer cancel()

	cmd := exec.CommandContext(execCtx, "sh", "-c", command)
	if cwd != "" {
		cmd.Dir = cwd
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 2 * time.Second

	rawEnv := os.Environ()
	envList := make([]string, 0, len(rawEnv)+len(childEnvVars))
	for _, kv := range rawEnv {
		if key, _, ok := strings.Cut(kv, "="); ok {
			if key == "HARBOR_VAULT_KEY" || key == "HARBOR_TOKEN" {
				continue
			}
			if _, override := childEnvVars[key]; override {
				continue
			}
		}
		envList = append(envList, kv)
	}
	envKeys := make([]string, 0, len(childEnvVars))
	for k := range childEnvVars {
		envKeys = append(envKeys, k)
	}
	sort.Strings(envKeys)
	for _, k := range envKeys {
		envList = append(envList, k+"="+childEnvVars[k])
	}
	cmd.Env = envList

	stdoutBuf := &cappedBuffer{limit: maxRunOutputBytes}
	stderrBuf := &cappedBuffer{limit: maxRunOutputBytes}
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf

	runErr := cmd.Run()
	timedOut := errors.Is(execCtx.Err(), context.DeadlineExceeded)
	exitCode := 0
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else if timedOut {
			exitCode = 124
		} else {
			return fmt.Sprintf("failed to execute command: %v", runErr), true
		}
	}

	injectedKeys := make([]string, 0, len(entries))
	anyScriptOnly := false
	for _, entry := range entries {
		injectedKeys = append(injectedKeys, entry.Key)
		if entry.ProxyOnly {
			anyScriptOnly = true
		}
	}
	auditMode := "direct"
	if len(proxiedKeys) > 0 {
		auditMode = "proxy"
	} else if anyScriptOnly {
		auditMode = "script"
	}
	h.recordSecretAudit(agent, "harbor_run_with_secrets", injectedKeys, "allowed", auditMode, "")

	payload := map[string]any{
		"exitCode":     exitCode,
		"timedOut":     timedOut,
		"stdout":       scrubInjectedOutput(stdoutBuf.String(), h.vault, envVars, entries, proxyToken),
		"stderr":       scrubInjectedOutput(stderrBuf.String(), h.vault, envVars, entries, proxyToken),
		"injectedKeys": injectedKeys,
	}
	if len(proxiedKeys) > 0 {
		payload["proxiedKeys"] = proxiedKeys
	}
	outPayload, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return fmt.Sprintf("failed to encode command output: %v", err), true
	}
	return string(outPayload), false
}
