package server

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"time"

	"harbor/internal/connectors"
	"harbor/internal/events"
	"harbor/internal/jenkins"
	"harbor/internal/mcp"
	"harbor/internal/model"
	"harbor/internal/secrets"
	"harbor/internal/store"
	"harbor/internal/terminal"
	"harbor/internal/version"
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
	store             *store.Store
	vault             *secrets.Vault
	connectors        *connectors.Manager
	broker            *events.Broker
	term              *terminal.Manager
	watcher           *watcher.Manager
	mcpHandler        *mcp.Handler
	bashMu            sync.Mutex
	bashSnaps         map[string]bashSnapEntry
	deployMu          sync.Mutex
	deployCache       map[string]deployCacheEntry
	prMu              sync.Mutex
	prCache           map[string]prCacheEntry
	deployAPI         deployClient
	jenkinsCfg        *jenkins.ConfigStore
	jenkinsChains     *jenkins.ChainManager
	jenkinsHTTPClient *http.Client
	jenkinsClientMu   sync.Mutex
	jenkinsClientKey  string
	jenkinsClient     *jenkins.Client
	uiFS              fs.FS
	authToken         string
	mux               *http.ServeMux
}

func New(st *store.Store, broker *events.Broker, term *terminal.Manager, watch *watcher.Manager) *Server {
	if term == nil {
		term = terminal.NewManager(terminal.Options{})
	}
	vault, err := secrets.NewVault(st.DataDir())
	if err != nil {
		log.Printf("warning: failed to initialize persistent secrets vault (%v); falling back to memory", err)
		vault, _ = secrets.NewVault("")
	}
	jenkinsCfg, jErr := jenkins.NewConfigStore(st.DataDir())
	if jErr != nil {
		log.Printf("warning: failed to initialize jenkins config (%v); falling back to memory", jErr)
		jenkinsCfg, _ = jenkins.NewConfigStore("")
	}
	connMgr, cErr := connectors.NewManager(st.DataDir())
	if cErr != nil {
		log.Printf("warning: failed to initialize connectors (%v); falling back to memory", cErr)
		connMgr, _ = connectors.NewManager("")
	}
	s := &Server{
		store:         st,
		vault:         vault,
		connectors:    connMgr,
		broker:        broker,
		term:          term,
		watcher:       watch,
		bashSnaps:     make(map[string]bashSnapEntry),
		deployCache:   make(map[string]deployCacheEntry),
		prCache:       make(map[string]prCacheEntry),
		deployAPI:     defaultDeployClient{},
		jenkinsCfg:    jenkinsCfg,
		jenkinsChains: jenkins.NewChainManager(),
		mux:           http.NewServeMux(),
	}
	s.mcpHandler = mcp.NewHandler(st, broker, watch, s.refreshAgentDiff)
	s.mcpHandler.SetDeploymentsFetcher(s.fetchAgentDeploymentsForMCP)
	s.mcpHandler.SetSecretsVault(vault)
	s.mcpHandler.SetConnectorsManager(connMgr)
	s.mcpHandler.SetSessionStarter(func(ag model.Agent) error {
		_, err := s.term.Ensure(ag)
		return err
	})
	s.registerRoutes()
	return s
}

func (s *Server) SetAuthToken(token string) {
	s.authToken = strings.TrimSpace(token)
}

func (s *Server) registerRoutes() {
	s.mux.HandleFunc("GET /api/health", s.handleHealth)
	s.mux.HandleFunc("GET /api/version", s.handleVersion)
	s.mux.HandleFunc("GET /api/secrets", s.handleListSecrets)
	s.mux.HandleFunc("POST /api/secrets", s.handleCreateSecret)
	s.mux.HandleFunc("POST /api/secrets/unlock", s.handleUnlockSecrets)
	s.mux.HandleFunc("POST /api/secrets/lock", s.handleLockSecrets)
	s.mux.HandleFunc("POST /api/secrets/passphrase", s.handleSetSecretsPassphrase)
	s.mux.HandleFunc("POST /api/secrets/passphrase/remove", s.handleRemoveSecretsPassphrase)
	s.mux.HandleFunc("GET /api/secrets/approvals", s.handleListSecretApprovals)
	s.mux.HandleFunc("POST /api/secrets/approvals/{id}", s.handleResolveSecretApproval)
	s.mux.HandleFunc("GET /api/secrets/audit", s.handleListSecretAudit)
	s.mux.HandleFunc("PATCH /api/secrets/{id}", s.handleUpdateSecret)
	s.mux.HandleFunc("DELETE /api/secrets/{id}", s.handleDeleteSecret)
	s.mux.HandleFunc("GET /api/secrets/{id}/reveal", s.handleRevealSecret)
	s.mux.HandleFunc("GET /api/jenkins/config", s.handleGetJenkinsConfig)
	s.mux.HandleFunc("PUT /api/jenkins/config", s.handleSaveJenkinsConfig)
	s.mux.HandleFunc("POST /api/jenkins/test", s.handleTestJenkins)
	s.mux.HandleFunc("GET /api/jenkins/jobs", s.handleListJenkinsJobs)
	s.mux.HandleFunc("POST /api/jenkins/discover", s.handleDiscoverJenkins)
	s.mux.HandleFunc("GET /api/events", s.handleEvents)
	s.mux.HandleFunc("GET /ws/agents/{id}/terminal", s.handleTerminalWS)

	s.mux.HandleFunc("GET /api/fs/dirs", s.handleListDirs)
	s.mux.HandleFunc("GET /api/fs/image", s.handleServeImage)
	s.mux.HandleFunc("GET /api/agents", s.handleListAgents)
	s.mux.HandleFunc("POST /api/agents", s.handleCreateAgent)
	s.mux.HandleFunc("PATCH /api/agents/{id}", s.handleUpdateAgent)
	s.mux.HandleFunc("DELETE /api/agents/{id}", s.handleDeleteAgent)
	s.mux.HandleFunc("POST /api/agents/{id}/archive", s.handleArchiveAgent)
	s.mux.HandleFunc("POST /api/agents/{id}/restore", s.handleRestoreAgent)
	s.mux.HandleFunc("POST /api/agents/{id}/restart", s.handleRestartAgent)
	s.mux.HandleFunc("POST /api/agents/{id}/touch", s.handleTouchAgent)

	s.mux.HandleFunc("POST /api/agents/{id}/targets", s.handleAddTarget)
	s.mux.HandleFunc("DELETE /api/agents/{id}/targets/{targetId}", s.handleRemoveTarget)

	s.mux.HandleFunc("GET /api/agents/{id}/plan", s.handleGetPlan)
	s.mux.HandleFunc("GET /api/agents/{id}/plan/history", s.handleGetPlanHistory)
	s.mux.HandleFunc("POST /api/agents/{id}/plan", s.handleUpsertPlan)
	s.mux.HandleFunc("POST /api/agents/{id}/plan/feedback", s.handleSendPlanFeedback)
	s.mux.HandleFunc("PATCH /api/agents/{id}/plan/steps/{stepId}", s.handleUpdatePlanStep)

	s.mux.HandleFunc("GET /api/agents/{id}/diff", s.handleGetDiff)
	s.mux.HandleFunc("GET /api/agents/{id}/diff/file", s.handleGetSingleFileDiff)
	s.mux.HandleFunc("POST /api/agents/{id}/diff/discard", s.handleDiscardDiffFile)

	s.mux.HandleFunc("GET /api/agents/{id}/issues", s.handleGetIssues)
	s.mux.HandleFunc("POST /api/agents/{id}/issues", s.handleRaiseIssues)
	s.mux.HandleFunc("PATCH /api/agents/{id}/issues/{issueId}", s.handleUpdateIssueStatus)
	s.mux.HandleFunc("POST /api/agents/{id}/issues/github-review", s.handlePostIssuesGitHubReview)
	s.mux.HandleFunc("POST /api/agents/{id}/issues/{issueId}/github-comment", s.handlePostIssueGitHubComment)

	s.mux.HandleFunc("GET /api/agents/{id}/tests", s.handleGetTests)
	s.mux.HandleFunc("POST /api/agents/{id}/tests", s.handleUpsertTests)
	s.mux.HandleFunc("PATCH /api/agents/{id}/tests/{testId}", s.handleUpdateTest)
	s.mux.HandleFunc("DELETE /api/agents/{id}/tests/{testId}", s.handleDeleteTest)

	s.mux.HandleFunc("POST /api/agents/{id}/feedback", s.handleSendFeedback)
	s.mux.HandleFunc("POST /api/agents/{id}/prompt", s.handleSendPrompt)
	s.mux.HandleFunc("POST /api/agents/{id}/attachments", s.handleUploadAttachment)
	s.mux.HandleFunc("GET /api/agents/{id}/files", s.handleSearchAgentFiles)
	s.mux.HandleFunc("GET /api/agents/{id}/prs", s.handleGetPRs)
	s.mux.HandleFunc("GET /api/agents/{id}/deployments", s.handleGetDeployments)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/dispatch", s.handleDispatchDeployment)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/approvals", s.handleReviewDeploymentApproval)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/runs/{runId}/rerun", s.handleRerunDeploymentRun)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/runs/{runId}/cancel", s.handleCancelDeploymentRun)
	s.mux.HandleFunc("POST /api/agents/{id}/deployments/runs/{runId}/send-logs", s.handleSendDeploymentFailureLogs)
	s.mux.HandleFunc("POST /api/hooks/{id}", s.handleHook)

	s.mux.HandleFunc("GET /api/connectors", s.handleListConnectors)
	s.mux.HandleFunc("POST /api/connectors", s.handleCreateConnector)
	s.mux.HandleFunc("PATCH /api/connectors/{id}", s.handleUpdateConnector)
	s.mux.HandleFunc("DELETE /api/connectors/{id}", s.handleDeleteConnector)
	s.mux.HandleFunc("POST /api/connectors/{id}/token/rotate", s.handleRotateConnectorToken)
	s.mux.HandleFunc("POST /api/connectors/{id}/test", s.handleTestConnector)
	s.mux.HandleFunc("GET /api/connectors/inbox", s.handleListConnectorInbox)
	s.mux.HandleFunc("POST /api/connectors/inbox/{itemId}/dispatch", s.handleDispatchConnectorInbox)
	s.mux.HandleFunc("PATCH /api/connectors/inbox/{itemId}", s.handleUpdateConnectorInbox)
	s.mux.HandleFunc("DELETE /api/connectors/inbox/{itemId}", s.handleDeleteConnectorInbox)
	s.mux.HandleFunc("GET /api/connectors/outbox", s.handleListConnectorOutbox)
	s.mux.HandleFunc("POST /api/connectors/outbox/{pushId}/resolve", s.handleResolveConnectorOutbox)
	s.mux.HandleFunc("POST /api/connectors/outbox/{pushId}/retry", s.handleRetryConnectorOutbox)
	s.mux.HandleFunc("POST /api/connectors/{id}/inbound", s.handleInboundConnector)

	s.mux.Handle("/mcp/agents/{id}", s.mcpHandler)
	s.mux.HandleFunc("/", s.handleUI)
}

func isLoopbackRemoteAddr(remoteAddr string) bool {
	host := strings.TrimSpace(remoteAddr)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	if host == "" {
		return false
	}
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (s *Server) handleVersion(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, version.Current())
}

func (s *Server) isAuthorized(r *http.Request) bool {
	if s.authToken == "" {
		return true
	}
	path := r.URL.Path
	if path == "/api/health" || path == "/api/version" {
		return true
	}
	isProtected := strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/ws/") || strings.HasPrefix(path, "/mcp/")
	if !isProtected {
		return true
	}
	if strings.HasPrefix(path, "/api/connectors/") && strings.HasSuffix(path, "/inbound") {
		return true
	}
	if (strings.HasPrefix(path, "/api/hooks/") || strings.HasPrefix(path, "/mcp/")) && isLoopbackRemoteAddr(r.RemoteAddr) {
		return true
	}
	cand := ""
	if auth := strings.TrimSpace(r.Header.Get("Authorization")); auth != "" {
		if len(auth) > 7 && strings.EqualFold(auth[:7], "Bearer ") {
			cand = strings.TrimSpace(auth[7:])
		}
	}
	if cand == "" {
		cand = strings.TrimSpace(r.URL.Query().Get("token"))
	}
	if cand == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(cand), []byte(s.authToken)) == 1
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
	if !s.isAuthorized(r) {
		writeError(w, http.StatusUnauthorized, "unauthorized")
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
	if rv := reflect.ValueOf(v); rv.IsValid() && rv.Kind() == reflect.Slice && rv.IsNil() {
		_, _ = w.Write([]byte("[]\n"))
		return
	}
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
