package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"

	"harbor/internal/events"
	"harbor/internal/model"
	"harbor/internal/terminal"
)

type wsControlMessage struct {
	Type string `json:"type"`
	Data string `json:"data,omitempty"`
	Cols uint16 `json:"cols,omitempty"`
	Rows uint16 `json:"rows,omitempty"`
}

func (s *Server) handleTerminalWS(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if agent.Archived {
		writeError(w, http.StatusConflict, "agent is archived")
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns: wsOriginPatterns(),
	})
	if err != nil {
		return
	}
	defer conn.CloseNow()

	sess, err := s.term.Ensure(agent)
	if err != nil {
		var notice string
		if errors.Is(err, terminal.ErrInvalidCwd) {
			notice = fmt.Sprintf(
				"\r\n\x1b[33m⚠ Cannot start terminal: working directory %q does not exist.\x1b[0m\r\n\x1b[90mSpawn a new agent pointing to an existing local repo or folder to launch claude.\x1b[0m\r\n",
				agent.Cwd,
			)
		} else {
			notice = fmt.Sprintf("\r\n\x1b[31m✖ Failed to start command: %v\x1b[0m\r\n", err)
		}
		_ = conn.Write(r.Context(), websocket.MessageBinary, []byte(notice))
		_ = conn.Close(websocket.StatusCode(4001), "session unavailable")
		return
	}

	if agent.InitialPrompt != "" || agent.Status == model.AgentStatusExited {
		var upd model.UpdateAgentInput
		if agent.InitialPrompt != "" {
			empty := ""
			upd.InitialPrompt = &empty
		}
		wasExited := agent.Status == model.AgentStatusExited
		if wasExited {
			idle := model.AgentStatusIdle
			detail := "Connected"
			upd.Status = &idle
			upd.StatusDetail = &detail
		}
		if updated, uErr := s.store.UpdateAgent(id, upd); uErr == nil && wasExited {
			s.broker.Publish(events.Event{
				Type:    "agent.updated",
				AgentID: id,
				Payload: updated,
			})
		}
	}

	snapshot, ch, unsubscribe := sess.Subscribe()
	defer unsubscribe()

	if len(snapshot) > 0 {
		if err := conn.Write(r.Context(), websocket.MessageBinary, snapshot); err != nil {
			return
		}
	}

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	var exitedNormally atomic.Bool
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer cancel()
		for {
			select {
			case <-ctx.Done():
				return
			case chunk, open := <-ch:
				if !open {
					exitedNormally.Store(true)
					return
				}
				if err := conn.Write(ctx, websocket.MessageBinary, chunk); err != nil {
					return
				}
			}
		}
	}()

readLoop:
	for {
		msgType, data, err := conn.Read(ctx)
		if err != nil {
			break
		}
		if msgType == websocket.MessageBinary {
			if err := sess.Write(data); err != nil {
				break
			}
			if len(data) > 0 {
				_, _, _ = s.touchAndPublishAgent(id, 15*time.Second)
			}
			continue
		}

		var ctrl wsControlMessage
		if err := json.Unmarshal(data, &ctrl); err != nil {
			continue
		}
		switch ctrl.Type {
		case "input":
			if ctrl.Data != "" {
				if err := sess.Write([]byte(ctrl.Data)); err != nil {
					break readLoop
				}
				_, _, _ = s.touchAndPublishAgent(id, 15*time.Second)
			}
		case "resize":
			if ctrl.Cols > 0 && ctrl.Rows > 0 {
				_ = sess.Resize(ctrl.Cols, ctrl.Rows)
			}
		}
	}

	cancel()
	wg.Wait()
	if exitedNormally.Load() {
		_ = conn.Close(websocket.StatusNormalClosure, "session exited")
	}
}

func buildSessionHandoffPrompt(agent model.Agent, plan *model.AgentPlan, issues []model.ReviewIssue) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Continuing session %q cleanly in a fresh context window.\n", agent.Name)
	if plan != nil {
		fmt.Fprintf(&b, "\nActive Plan v%d (%s): %s\n", plan.Version, plan.Status, plan.Title)
		if plan.Summary != "" {
			fmt.Fprintf(&b, "Summary: %s\n", plan.Summary)
		}
		var remSteps []string
		for _, st := range plan.Steps {
			if st.Status == "pending" || st.Status == "in_progress" {
				remSteps = append(remSteps, fmt.Sprintf("- %s [%s]: %s", st.ID, st.Status, st.Title))
				if len(remSteps) >= 12 {
					break
				}
			}
		}
		if len(remSteps) > 0 {
			b.WriteString("Remaining steps:\n")
			b.WriteString(strings.Join(remSteps, "\n"))
			b.WriteByte('\n')
		}
		var pendingVerify []string
		for _, v := range plan.Verification {
			if v.Status != "passed" {
				pendingVerify = append(pendingVerify, fmt.Sprintf("- %s [%s]: %s", v.ID, v.Status, v.Label))
				if len(pendingVerify) >= 6 {
					break
				}
			}
		}
		if len(pendingVerify) > 0 {
			b.WriteString("Unpassed checks:\n")
			b.WriteString(strings.Join(pendingVerify, "\n"))
			b.WriteByte('\n')
		}
	}
	var openIssues []string
	for _, iss := range issues {
		if iss.Status == model.IssueStatusOpen {
			openIssues = append(openIssues, fmt.Sprintf("- [%s] %s (%s:%d): %s", iss.Severity, iss.ID, iss.FilePath, iss.LineNumber, iss.Title))
			if len(openIssues) >= 10 {
				break
			}
		}
	}
	if len(openIssues) > 0 {
		b.WriteString("\nOpen Harbor issues:\n")
		b.WriteString(strings.Join(openIssues, "\n"))
		b.WriteByte('\n')
	}
	b.WriteString("\nPick up directly from here using Harbor MCP tools rather than re-reading unrelated files.")
	out := strings.TrimSpace(b.String())
	if len(out) > 1500 {
		out = out[:1497] + "..."
	}
	return out
}

func (s *Server) handleRestartAgent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	handoff := r.URL.Query().Get("handoff") == "1" || strings.EqualFold(r.URL.Query().Get("handoff"), "true")
	fresh := handoff || r.URL.Query().Get("fresh") == "1" || strings.EqualFold(r.URL.Query().Get("fresh"), "true")
	if fresh {
		if s.mcpHandler != nil {
			s.mcpHandler.ClearAgentSecretGrants(id)
		}
		empty := ""
		zero := 0
		upd := model.UpdateAgentInput{
			ClaudeSessionID: &empty,
			ContextPercent:  &zero,
			ContextTokens:   &zero,
			CanaryStatus:    &empty,
			CanaryMisses:    &zero,
		}
		if !handoff {
			upd.InitialPrompt = &empty
		}
		if updated, err := s.store.UpdateAgent(id, upd); err == nil {
			agent = updated
		}
	}

	var restartErr error
	if handoff {
		plan, _ := s.store.GetPlan(id)
		issues, _ := s.store.GetIssues(id)
		agent.InitialPrompt = buildSessionHandoffPrompt(agent, plan, issues)
		_, restartErr = s.term.RestartWithPrompt(agent)
	} else {
		_, restartErr = s.term.Restart(agent)
	}
	if restartErr != nil {
		if errors.Is(restartErr, terminal.ErrInvalidCwd) {
			writeError(w, http.StatusBadRequest, restartErr.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, restartErr.Error())
		return
	}

	status := model.AgentStatusIdle
	detail := "Session restarted"
	if handoff {
		detail = "Continued in fresh session (handoff)"
	} else if fresh {
		detail = "Fresh session started"
	} else if agent.ClaudeSessionID != "" {
		detail = "Session resumed"
	}
	updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
		Status:        &status,
		StatusDetail:  &detail,
		TouchLastUsed: true,
	})
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "agent.updated",
		AgentID: id,
		Payload: updated,
	})
	writeJSON(w, http.StatusOK, updated)
}
