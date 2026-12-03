package server

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"harbor/internal/events"
	"harbor/internal/mcp"
	"harbor/internal/store"
	"harbor/internal/terminal"
	"harbor/internal/watcher"
)

const maxRequestBodyBytes = 2 << 20 // 2 MiB

type bashSnapEntry struct {
	rootDir    string
	extraRoots []string
	repos      map[string]map[string]string
	at         time.Time
}

type Server struct {
	store       *store.Store
	broker      *events.Broker
	term        *terminal.Manager
	watcher     *watcher.Manager
	mcpHandler  *mcp.Handler
	bashMu      sync.Mutex
	bashSnaps   map[string]bashSnapEntry
	deployMu    sync.Mutex
	deployCache map[string]deployCacheEntry
	prMu        sync.Mutex
	prCache     map[string]prCacheEntry
	deployAPI   deployClient
	uiFS        fs.FS
	mux         *http.ServeMux
}

func New(st *store.Store, broker *events.Broker, term *terminal.Manager, watch *watcher.Manager) *Server {
	if term == nil {
		term = terminal.NewManager(terminal.Options{})
	}
	s := &Server{
		store:       st,
		broker:      broker,
		term:        term,
		watcher:     watch,
		bashSnaps:   make(map[string]bashSnapEntry),
		deployCache: make(map[string]deployCacheEntry),
		prCache:     make(map[string]prCacheEntry),
		deployAPI:   defaultDeployClient{},
		mux:         http.NewServeMux(),
	}
	s.mcpHandler = mcp.NewHandler(st, broker, watch, s.refreshAgentDiff)
	s.mcpHandler.SetDeploymentsFetcher(s.fetchAgentDeploymentsForMCP)
	s.registerRoutes()
	return s
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/events", s.handleEvents)
	s.mux.HandleFunc("GET /ws/agents/{id}/terminal", s.handleTerminalWS)

	s.mux.HandleFunc("GET /api/fs/dirs", s.handleListDirs)
	s.mux.HandleFunc("GET /api/agents", s.handleListAgents)
	s.mux.HandleFunc("POST /api/agents", s.handleCreateAgent)
	s.mux.HandleFunc("PATCH /api/agents/{id}", s.handleUpdateAgent)
	s.mux.HandleFunc("DELETE /api/agents/{id}", s.handleDeleteAgent)
	s.mux.HandleFunc("POST /api/agents/{id}/restart", s.handleRestartAgent)

	s.mux.HandleFunc("POST /api/agents/{id}/targets", s.handleAddTarget)
	s.mux.HandleFunc("DELETE /api/agents/{id}/targets/{targetId}", s.handleRemoveTarget)

	s.mux.HandleFunc("GET /api/agents/{id}/plan", s.handleGetPlan)
	s.mux.HandleFunc("GET /api/agents/{id}/plan/history", s.handleGetPlanHistory)
	s.mux.HandleFunc("POST /api/agents/{id}/plan", s.handleUpsertPlan)
	s.mux.HandleFunc("POST /api/agents/{id}/plan/feedback", s.handleSendPlanFeedback)
	s.mux.HandleFunc("PATCH /api/agents/{id}/plan/steps/{stepId}", s.handleUpdatePlanStep)

	s.mux.HandleFunc("GET /api/agents/{id}/diff", s.handleGetDiff)
	s.mux.HandleFunc("GET /api/agents/{id}/diff/file", s.handleGetSingleFileDiff)

	s.mux.HandleFunc("GET /api/agents/{id}/issues", s.handleGetIssues)
	s.mux.HandleFunc("POST /api/agents/{id}/issues", s.handleRaiseIssues)
	s.mux.HandleFunc("PATCH /api/agents/{id}/issues/{issueId}", s.handleUpdateIssueStatus)
	s.mux.HandleFunc("POST /api/agents/{id}/issues/github-review", s.handlePostIssuesGitHubReview)
	s.mux.HandleFunc("POST /api/agents/{id}/issues/{issueId}/github-comment", s.handlePostIssueGitHubComment)

	s.mux.HandleFunc("POST /api/agents/{id}/feedback", s.handleSendFeedback)
	s.mux.HandleFunc("GET /api/agents/{id}/prs", s.handleGetPRs)
	s.mux.HandleFunc("GET /api/agents/{id}/deployments", s.handleGetDeployments)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/dispatch", s.handleDispatchDeployment)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/approvals", s.handleReviewDeploymentApproval)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/runs/{runId}/rerun", s.handleRerunDeploymentRun)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/runs/{runId}/cancel", s.handleCancelDeploymentRun)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/runs/{runId}/send-logs", s.handleSendDeploymentFailureLogs)
	s.mux.HandleFunc("POST /api/hooks/{id}", s.handleHook)

	s.mux.Handle("/mcp/agents/{id}", s.mcpHandler)
	s.mux.HandleFunc("/", s.handleUI)
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	defer func() {
		if rec := recover(); rec != nil {
			log.Printf("panic handling %s %s: %v", r.Method, r.URL.Path, rec)
			writeError(w, http.StatusInternalServerError, "internal server error")
		}
	}()

	start := time.Now()
	if applyCORS(w, r) {
		return
	}
	s.mux.ServeHTTP(w, r)
	if r.URL.Path != "/api/events" &&
		r.URL.Path != "/api/health" &&
		!strings.HasPrefix(r.URL.Path, "/ws/") &&
		!strings.HasPrefix(r.URL.Path, "/assets/") {
		log.Printf("%s %s (%s)", r.Method, r.URL.Path, time.Since(start).Round(time.Microsecond))
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("writeJSON error: %v", err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func writeStoreError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, store.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(dst); err != nil {
		if errors.Is(err, io.EOF) {
			return errors.New("request body is empty")
		}
		return err
	}
	return nil
}
