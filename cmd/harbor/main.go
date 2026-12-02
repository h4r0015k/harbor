package main

import (
	"context"
	"errors"
	"flag"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/model"
	"harbor/internal/server"
	"harbor/internal/store"
	"harbor/internal/terminal"
	"harbor/internal/watcher"
	"harbor/internal/webui"
)

func defaultDataPath() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ".harbor/state.json"
	}
	return filepath.Join(home, ".harbor", "state.json")
}

func refreshAgentDiff(ctx context.Context, st *store.Store, broker *events.Broker, agent model.Agent, publishDiff bool) {
	files, hasReal, branches := git.CollectAgentDiffs(ctx, agent, model.DiffModeWorking, model.DiffScopeSession)
	if !hasReal {
		return
	}
	if updated, changed := st.UpdateTargetStats(agent.ID, files, branches); changed {
		broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: agent.ID,
			Payload: updated,
		})
	}
	if publishDiff {
		broker.Publish(events.Event{
			Type:    "diff.updated",
			AgentID: agent.ID,
		})
	}
}

func resolveUIFS(uiDir string) (fs.FS, string) {
	if trimmed := strings.TrimSpace(uiDir); trimmed != "" {
		dir := model.ExpandHome(trimmed)
		info, err := os.Stat(filepath.Join(dir, "index.html"))
		if err != nil || info.IsDir() {
			log.Fatalf("ui-dir %q must contain index.html", dir)
		}
		return os.DirFS(dir), dir
	}
	if embedded := webui.FS(); embedded != nil {
		return embedded, "embedded"
	}
	return nil, "none"
}

func main() {
	addr := flag.String("addr", "127.0.0.1:7777", "listen address")
	dataPath := flag.String("data", defaultDataPath(), "path to JSON state file (empty for in-memory)")
	cmdName := flag.String("cmd", "claude", "command to spawn inside each agent PTY (e.g. claude or bash)")
	demo := flag.Bool("demo", false, "seed sample agents, diffs, plans, and issues if state is empty")
	uiDir := flag.String("ui-dir", "", "optional directory of built web UI assets (overrides embedded UI)")
	flag.Parse()

	st, err := store.New(model.ExpandHome(*dataPath))
	if err != nil {
		log.Fatalf("init store: %v", err)
	}
	if *demo {
		if err := st.SeedDemoIfEmpty(); err != nil {
			log.Fatalf("seed demo data: %v", err)
		}
	}

	broker := events.NewBroker()
	termMgr := terminal.NewManager(terminal.Options{
		Command:   *cmdName,
		HarborURL: "http://" + *addr,
		OnExit: func(agentID string, waitErr error) {
			status := model.AgentStatusExited
			detail := "Session exited"
			if waitErr != nil {
				detail = "Exited with error"
			}
			if updated, updateErr := st.UpdateAgent(agentID, model.UpdateAgentInput{
				Status:       &status,
				StatusDetail: &detail,
			}); updateErr == nil {
				broker.Publish(events.Event{
					Type:    "agent.updated",
					AgentID: agentID,
					Payload: updated,
				})
			}
		},
	})

	watchMgr, err := watcher.New(250*time.Millisecond, func(agentID string) {
		if ag, ok := st.GetAgent(agentID); ok {
			refreshAgentDiff(context.Background(), st, broker, ag, true)
		}
	})
	if err != nil {
		log.Printf("warning: file watcher disabled: %v", err)
	}

	initialAgents := st.ListAgents()
	if watchMgr != nil {
		watchMgr.SyncAll(initialAgents)
	}
	go func(list []model.Agent) {
		for _, ag := range list {
			refreshAgentDiff(context.Background(), st, broker, ag, true)
		}
	}(initialAgents)

	srv := server.New(st, broker, termMgr, watchMgr)
	uiFS, uiMode := resolveUIFS(*uiDir)
	srv.SetUI(uiFS)

	// No global WriteTimeout because SSE /api/events and WebSocket streams stay open indefinitely.
	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           srv,
		ReadHeaderTimeout: 5 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("harbor listening on http://%s (ui=%s, cmd=%s, demo=%v)", *addr, uiMode, *cmdName, *demo)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("http server: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("shutting down harbor...")

	if watchMgr != nil {
		watchMgr.Close()
	}
	termMgr.CloseAll()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
}
