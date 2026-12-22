package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"harbor/internal/connectors"
	"harbor/internal/events"
	"harbor/internal/model"
)

const hookApprovalTimeout = 180 * time.Second

func connectorToolDefinitions() []toolDefinition {
	return []toolDefinition{
		{
			Name:        "harbor_hooks_list",
			Description: "List external Harbor Hooks (Google Chat, Mail, Zoho, etc.) without returning webhook tokens or secrets.",
			InputSchema: map[string]any{
				"type":       "object",
				"properties": map[string]any{},
			},
		},
		{
			Name:        "harbor_hooks_read",
			Description: "Read recent inbound messages/events captured in Harbor Hook Inbox.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"hookId": map[string]any{"type": "string", "description": "Optional hook ID filter (e.g. gchat, mail)."},
					"status": map[string]any{"type": "string", "enum": []string{"open", "dispatched", "dismissed"}},
					"limit":  map[string]any{"type": "integer", "description": "Max items to return (default 20)."},
				},
			},
		},
		{
			Name:        "harbor_hook_push",
			Description: "Send an action or reply via a registered Harbor Hook's outbound handler. Pauses for user approval & optional edits unless auto-approved on the hook.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"hookId":     map[string]any{"type": "string", "description": "Target hook ID (from harbor_hooks_list)."},
					"action":     map[string]any{"type": "string", "description": "Action name (e.g. reply, send_email, update_ticket)."},
					"externalId": map[string]any{"type": "string", "description": "Optional external thread/ticket ID to reply on."},
					"payload":    map[string]any{"type": "object", "description": "JSON payload forwarded to the hook's outbound script/URL."},
				},
				"required": []string{"hookId", "action"},
			},
		},
	}
}

func (h *Handler) toolHooksList() (string, bool) {
	if h.connectors == nil {
		return "Harbor hooks manager not initialized", true
	}
	hooks := h.connectors.ListHooks()
	if len(hooks) == 0 {
		return "No external hooks registered in Harbor yet.", false
	}
	type safeHook struct {
		ID              string `json:"id"`
		Name            string `json:"name"`
		Enabled         bool   `json:"enabled"`
		DefaultMode     string `json:"defaultMode"`
		OutboundType    string `json:"outboundType"`
		RequireApproval bool   `json:"requireApproval"`
		LastSeenAt      string `json:"lastSeenAt,omitempty"`
	}
	out := make([]safeHook, 0, len(hooks))
	for _, hk := range hooks {
		out = append(out, safeHook{
			ID:              hk.ID,
			Name:            hk.Name,
			Enabled:         hk.Enabled,
			DefaultMode:     hk.DefaultMode,
			OutboundType:    hk.OutboundType,
			RequireApproval: hk.RequireApproval,
			LastSeenAt:      hk.LastSeenAt,
		})
	}
	raw, _ := json.MarshalIndent(out, "", "  ")
	return string(raw), false
}

func (h *Handler) redactAny(v any) any {
	switch val := v.(type) {
	case string:
		return h.redact(val)
	case map[string]any:
		cp := make(map[string]any, len(val))
		for k, item := range val {
			cp[k] = h.redactAny(item)
		}
		return cp
	case []any:
		cp := make([]any, len(val))
		for i, item := range val {
			cp[i] = h.redactAny(item)
		}
		return cp
	default:
		return v
	}
}

func (h *Handler) toolHooksRead(rawArgs json.RawMessage) (string, bool) {
	if h.connectors == nil {
		return "Harbor hooks manager not initialized", true
	}
	var args struct {
		HookID string `json:"hookId"`
		Status string `json:"status"`
		Limit  int    `json:"limit"`
	}
	if len(rawArgs) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return fmt.Sprintf("invalid arguments: %v", err), true
		}
	}
	limit := args.Limit
	if limit <= 0 || limit > 50 {
		limit = 20
	}
	items := h.connectors.ListInbox(args.HookID, args.Status)
	if len(items) > limit {
		items = items[:limit]
	}
	for i := range items {
		items[i].Title = h.redact(items[i].Title)
		items[i].Body = h.redact(items[i].Body)
		items[i].Sender = h.redact(items[i].Sender)
		items[i].URL = h.redact(items[i].URL)
		if len(items[i].Metadata) > 0 {
			if redacted, ok := h.redactAny(items[i].Metadata).(map[string]any); ok {
				items[i].Metadata = redacted
			}
		}
	}
	if len(items) == 0 {
		return "No matching hook inbox items.", false
	}
	raw, _ := json.MarshalIndent(items, "", "  ")
	return string(raw), false
}

func (h *Handler) toolHookPush(ctx context.Context, agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	if h.connectors == nil {
		return "Harbor hooks manager not initialized", true
	}
	var args struct {
		HookID     string         `json:"hookId"`
		Action     string         `json:"action"`
		ExternalID string         `json:"externalId"`
		Payload    map[string]any `json:"payload"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}
	hookID := strings.ToLower(strings.TrimSpace(args.HookID))
	action := strings.TrimSpace(args.Action)
	if hookID == "" || action == "" {
		return "hookId and action are required", true
	}

	hook, ok := h.connectors.GetHook(hookID)
	if !ok {
		return fmt.Sprintf("hook %q not found", hookID), true
	}
	if !hook.Enabled {
		return fmt.Sprintf("hook %q is disabled", hookID), true
	}
	if hook.OutboundType == "" || hook.OutboundType == "none" {
		return fmt.Sprintf("hook %q has no outbound handler configured", hookID), true
	}

	extID := strings.TrimSpace(args.ExternalID)
	if extID == "" && agent.HookSource != nil && agent.HookSource.HookID == hook.ID {
		extID = agent.HookSource.ExternalID
	}

	if !hook.RequireApproval {
		out, _, execErr := connectors.ExecuteOutbound(ctx, hook, h.vault, connectors.OutboundRequest{
			Action:     action,
			ExternalID: extID,
			Payload:    args.Payload,
		})
		status := "sent"
		errMsg := ""
		if execErr != nil {
			status = "failed"
			errMsg = execErr.Error()
		}
		item, err := h.connectors.CreateOutboxItem(model.ConnectorOutboxItem{
			HookID:     hook.ID,
			HookName:   hook.Name,
			AgentID:    agent.ID,
			AgentName:  agent.Name,
			ExternalID: extID,
			Action:     action,
			Payload:    args.Payload,
			Status:     status,
			Response:   out,
			Error:      errMsg,
			ResolvedAt: time.Now().UTC().Format(time.RFC3339),
		})
		if err == nil {
			h.broker.Publish(events.Event{Type: "hook.outbox", Payload: item})
		}
		if execErr != nil {
			return fmt.Sprintf("Hook %q failed: %v", hook.ID, execErr), true
		}
		if out == "" {
			return fmt.Sprintf("Executed %s on hook %q.", action, hook.ID), false
		}
		return out, false
	}

	item, err := h.connectors.CreateOutboxItem(model.ConnectorOutboxItem{
		HookID:     hook.ID,
		HookName:   hook.Name,
		AgentID:    agent.ID,
		AgentName:  agent.Name,
		ExternalID: extID,
		Action:     action,
		Payload:    args.Payload,
		Status:     "pending",
	})
	if err != nil {
		return fmt.Sprintf("failed to queue outbox push: %v", err), true
	}

	ch := h.connectors.RegisterWaiter(item.ID)
	defer h.connectors.RemoveWaiter(item.ID)
	h.broker.Publish(events.Event{Type: "hook.outbox", Payload: item})

	timer := time.NewTimer(hookApprovalTimeout)
	defer timer.Stop()

	select {
	case res := <-ch:
		if res.Item.Status == "denied" {
			return fmt.Sprintf("User denied push to %q: %s", hook.ID, res.Item.Error), true
		}
		if res.Err != nil || res.Item.Status == "failed" {
			msg := res.Item.Error
			if msg == "" && res.Err != nil {
				msg = res.Err.Error()
			}
			return fmt.Sprintf("Hook %q execution failed: %s", hook.ID, msg), true
		}
		if res.Item.Response != "" {
			return fmt.Sprintf("Approved and sent to %q:\n%s", hook.ID, res.Item.Response), false
		}
		return fmt.Sprintf("Approved and sent %s to %q.", action, hook.ID), false

	case <-timer.C:
		if updated, ok := h.connectors.FailOutboxIfPending(item.ID, "Timed out waiting for Harbor approval"); ok {
			h.broker.Publish(events.Event{Type: "hook.outbox", Payload: updated})
		}
		return fmt.Sprintf("Timed out waiting for user approval on %q push (%s).", hook.ID, item.ID), true

	case <-ctx.Done():
		if updated, ok := h.connectors.FailOutboxIfPending(item.ID, "MCP request cancelled while waiting for approval"); ok {
			h.broker.Publish(events.Event{Type: "hook.outbox", Payload: updated})
		}
		return "MCP request cancelled while waiting for Harbor push approval.", true
	}
}
