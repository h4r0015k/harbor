package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"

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

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns: []string{"localhost:*", "127.0.0.1:*", "[::1]:*"},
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
		_ = conn.Close(websocket.StatusNormalClosure, "session unavailable")
		return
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
			}
		case "resize":
			if ctrl.Cols > 0 && ctrl.Rows > 0 {
				_ = sess.Resize(ctrl.Cols, ctrl.Rows)
			}
		}
	}

	cancel()
	wg.Wait()
}

func (s *Server) handleRestartAgent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	fresh := r.URL.Query().Get("fresh") == "1" || strings.EqualFold(r.URL.Query().Get("fresh"), "true")
	if fresh && agent.ClaudeSessionID != "" {
		empty := ""
		if updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
			ClaudeSessionID: &empty,
		}); err == nil {
			agent = updated
		}
	}

	if _, err := s.term.Restart(agent); err != nil {
		if errors.Is(err, terminal.ErrInvalidCwd) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	status := model.AgentStatusIdle
	detail := "Session restarted"
	if fresh {
		detail = "Fresh session started"
	} else if agent.ClaudeSessionID != "" {
		detail = "Session resumed"
	}
	updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
		Status:       &status,
		StatusDetail: &detail,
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
