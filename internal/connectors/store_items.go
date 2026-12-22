package connectors

import (
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"harbor/internal/model"
)

func cloneInboxItem(item model.ConnectorInboxItem) model.ConnectorInboxItem {
	cp := item
	cp.Metadata = maps.Clone(item.Metadata)
	return cp
}

func cloneOutboxItem(item model.ConnectorOutboxItem) model.ConnectorOutboxItem {
	cp := item
	cp.Payload = maps.Clone(item.Payload)
	return cp
}

func truncateRunes(s string, maxRunes int) string {
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	if maxRunes <= 3 {
		return string(runes[:maxRunes])
	}
	return string(runes[:maxRunes-3]) + "..."
}

func (m *Manager) AddInboxItem(hook model.ConnectorHook, in model.InboundHookInput) (model.ConnectorInboxItem, error) {
	now := time.Now().UTC().Format(time.RFC3339)
	title := strings.TrimSpace(in.Title)
	if title == "" {
		firstLine := truncateRunes(strings.TrimSpace(strings.SplitN(in.Body, "\n", 2)[0]), 80)
		if firstLine != "" {
			title = firstLine
		} else {
			title = fmt.Sprintf("Event from %s", hook.Name)
		}
	}
	item := model.ConnectorInboxItem{
		ID:         newID("inb"),
		HookID:     hook.ID,
		HookName:   hook.Name,
		ExternalID: strings.TrimSpace(in.ExternalID),
		Title:      title,
		Sender:     strings.TrimSpace(in.Sender),
		Body:       strings.TrimSpace(in.Body),
		URL:        strings.TrimSpace(in.URL),
		Metadata:   maps.Clone(in.Metadata),
		Status:     "open",
		ReceivedAt: now,
		UpdatedAt:  now,
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	prevInbox := slices.Clone(m.snap.Inbox)
	hookIdx := -1
	var prevLastSeen string
	for i := range m.snap.Hooks {
		if m.snap.Hooks[i].ID == hook.ID {
			hookIdx = i
			prevLastSeen = m.snap.Hooks[i].LastSeenAt
			m.snap.Hooks[i].LastSeenAt = now
			break
		}
	}
	m.snap.Inbox = append([]model.ConnectorInboxItem{item}, m.snap.Inbox...)
	if len(m.snap.Inbox) > maxInboxItems {
		m.snap.Inbox = m.snap.Inbox[:maxInboxItems]
	}
	if err := m.saveLocked(); err != nil {
		m.snap.Inbox = prevInbox
		if hookIdx >= 0 {
			m.snap.Hooks[hookIdx].LastSeenAt = prevLastSeen
		}
		return model.ConnectorInboxItem{}, err
	}
	return cloneInboxItem(item), nil
}

func (m *Manager) ListInbox(hookID, status string) []model.ConnectorInboxItem {
	m.mu.Lock()
	defer m.mu.Unlock()
	cleanHook := strings.ToLower(strings.TrimSpace(hookID))
	cleanStatus := strings.ToLower(strings.TrimSpace(status))
	out := make([]model.ConnectorInboxItem, 0, len(m.snap.Inbox))
	for _, item := range m.snap.Inbox {
		if cleanHook != "" && item.HookID != cleanHook {
			continue
		}
		if cleanStatus != "" && item.Status != cleanStatus {
			continue
		}
		out = append(out, cloneInboxItem(item))
	}
	return out
}

func (m *Manager) GetInboxItem(id string) (model.ConnectorInboxItem, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, item := range m.snap.Inbox {
		if item.ID == id {
			return cloneInboxItem(item), true
		}
	}
	return model.ConnectorInboxItem{}, false
}

func (m *Manager) FindLinkedAgent(hookID, externalID string) string {
	ext := strings.TrimSpace(externalID)
	if ext == "" {
		return ""
	}
	cleanHook := strings.ToLower(strings.TrimSpace(hookID))
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, item := range m.snap.Inbox {
		if item.HookID == cleanHook && item.ExternalID == ext && item.AgentID != "" {
			return item.AgentID
		}
	}
	return ""
}

func (m *Manager) UpdateInboxItem(id string, status, agentID, agentName string) (model.ConnectorInboxItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.snap.Inbox {
		if m.snap.Inbox[i].ID == id {
			prev := m.snap.Inbox[i]
			if status != "" {
				if status != "open" && status != "dispatched" && status != "dismissed" {
					return model.ConnectorInboxItem{}, fmt.Errorf("%w: invalid inbox status %q", ErrInvalidInput, status)
				}
				m.snap.Inbox[i].Status = status
			}
			if agentID != "" {
				m.snap.Inbox[i].AgentID = agentID
			}
			if agentName != "" {
				m.snap.Inbox[i].AgentName = agentName
			}
			m.snap.Inbox[i].UpdatedAt = time.Now().UTC().Format(time.RFC3339)
			if err := m.saveLocked(); err != nil {
				m.snap.Inbox[i] = prev
				return model.ConnectorInboxItem{}, err
			}
			return cloneInboxItem(m.snap.Inbox[i]), nil
		}
	}
	return model.ConnectorInboxItem{}, ErrNotFound
}

func (m *Manager) DeleteInboxItem(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.snap.Inbox {
		if m.snap.Inbox[i].ID == id {
			prev := slices.Clone(m.snap.Inbox)
			m.snap.Inbox = append(m.snap.Inbox[:i], m.snap.Inbox[i+1:]...)
			if err := m.saveLocked(); err != nil {
				m.snap.Inbox = prev
				return err
			}
			return nil
		}
	}
	return ErrNotFound
}

func (m *Manager) CreateOutboxItem(item model.ConnectorOutboxItem) (model.ConnectorOutboxItem, error) {
	item.ID = newID("out")
	item.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	item.Payload = maps.Clone(item.Payload)
	if item.Status == "" {
		item.Status = "pending"
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	prevOutbox := slices.Clone(m.snap.Outbox)
	m.snap.Outbox = append([]model.ConnectorOutboxItem{item}, m.snap.Outbox...)
	if len(m.snap.Outbox) > maxOutboxItems {
		m.snap.Outbox = m.snap.Outbox[:maxOutboxItems]
	}
	if err := m.saveLocked(); err != nil {
		m.snap.Outbox = prevOutbox
		return model.ConnectorOutboxItem{}, err
	}
	return cloneOutboxItem(item), nil
}

func (m *Manager) ListOutbox() []model.ConnectorOutboxItem {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]model.ConnectorOutboxItem, 0, len(m.snap.Outbox))
	for _, item := range m.snap.Outbox {
		out = append(out, cloneOutboxItem(item))
	}
	return out
}

func (m *Manager) GetOutboxItem(id string) (model.ConnectorOutboxItem, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, item := range m.snap.Outbox {
		if item.ID == id {
			return cloneOutboxItem(item), true
		}
	}
	return model.ConnectorOutboxItem{}, false
}

// ClaimOutboxItem atomically transitions an outbox item from expectedStatus to nextStatus.
func (m *Manager) ClaimOutboxItem(id, expectedStatus, nextStatus string) (model.ConnectorOutboxItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.snap.Outbox {
		if m.snap.Outbox[i].ID == id {
			if m.snap.Outbox[i].Status != expectedStatus {
				return model.ConnectorOutboxItem{}, fmt.Errorf("%w: outbox item status is %q", ErrConflict, m.snap.Outbox[i].Status)
			}
			prev := m.snap.Outbox[i]
			m.snap.Outbox[i].Status = nextStatus
			if nextStatus == "sending" {
				m.snap.Outbox[i].Error = ""
			}
			if nextStatus == "denied" {
				m.snap.Outbox[i].ResolvedAt = time.Now().UTC().Format(time.RFC3339)
			}
			if err := m.saveLocked(); err != nil {
				m.snap.Outbox[i] = prev
				return model.ConnectorOutboxItem{}, err
			}
			return cloneOutboxItem(m.snap.Outbox[i]), nil
		}
	}
	return model.ConnectorOutboxItem{}, ErrNotFound
}

// FailOutboxIfPending marks an outbox item failed only if it is still pending.
func (m *Manager) FailOutboxIfPending(id, errMsg string) (model.ConnectorOutboxItem, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.snap.Outbox {
		if m.snap.Outbox[i].ID == id {
			if m.snap.Outbox[i].Status != "pending" {
				return model.ConnectorOutboxItem{}, false
			}
			prev := m.snap.Outbox[i]
			m.snap.Outbox[i].Status = "failed"
			m.snap.Outbox[i].Error = errMsg
			m.snap.Outbox[i].ResolvedAt = time.Now().UTC().Format(time.RFC3339)
			if err := m.saveLocked(); err != nil {
				m.snap.Outbox[i] = prev
				return model.ConnectorOutboxItem{}, false
			}
			return cloneOutboxItem(m.snap.Outbox[i]), true
		}
	}
	return model.ConnectorOutboxItem{}, false
}

func (m *Manager) UpdateOutboxItem(id string, status, response, errMsg string, payload map[string]any) (model.ConnectorOutboxItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for i := range m.snap.Outbox {
		if m.snap.Outbox[i].ID == id {
			prev := m.snap.Outbox[i]
			if status != "" {
				m.snap.Outbox[i].Status = status
			}
			if payload != nil {
				m.snap.Outbox[i].Payload = maps.Clone(payload)
			}
			m.snap.Outbox[i].Response = response
			m.snap.Outbox[i].Error = errMsg
			if status == "sent" || status == "failed" || status == "denied" {
				m.snap.Outbox[i].ResolvedAt = time.Now().UTC().Format(time.RFC3339)
			}
			if err := m.saveLocked(); err != nil {
				m.snap.Outbox[i] = prev
				return model.ConnectorOutboxItem{}, err
			}
			return cloneOutboxItem(m.snap.Outbox[i]), nil
		}
	}
	return model.ConnectorOutboxItem{}, ErrNotFound
}

func (m *Manager) RegisterWaiter(pushID string) <-chan PushResolution {
	ch := make(chan PushResolution, 1)
	m.waiterMu.Lock()
	m.waiters[pushID] = ch
	m.waiterMu.Unlock()
	return ch
}

func (m *Manager) RemoveWaiter(pushID string) {
	m.waiterMu.Lock()
	delete(m.waiters, pushID)
	m.waiterMu.Unlock()
}

func (m *Manager) ResolveWaiter(pushID string, res PushResolution) {
	m.waiterMu.Lock()
	ch, ok := m.waiters[pushID]
	if ok {
		delete(m.waiters, pushID)
	}
	m.waiterMu.Unlock()
	if ok {
		select {
		case ch <- res:
		default:
		}
	}
}
