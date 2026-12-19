package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"harbor/internal/jenkins"
	"harbor/internal/model"
	"harbor/internal/secrets"
)

func jenkinsClientFingerprint(entry model.SecretEntry, token, proxyUser, proxyPass string, httpClient *http.Client) string {
	h := sha256.New()
	for _, part := range []string{
		strings.TrimSpace(entry.URL),
		strings.TrimSpace(entry.Username),
		token,
		strings.TrimSpace(proxyUser),
		proxyPass,
		fmt.Sprintf("%p", httpClient),
	} {
		h.Write([]byte(part))
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (s *Server) clearCachedJenkinsClient() {
	s.jenkinsClientMu.Lock()
	s.jenkinsClientKey = ""
	s.jenkinsClient = nil
	s.jenkinsClientMu.Unlock()
}

func (s *Server) jenkinsClientForSecrets(secretID, proxySecretID string) (*jenkins.Client, model.SecretEntry, error) {
	sid := strings.TrimSpace(secretID)
	if sid == "" {
		return nil, model.SecretEntry{}, fmt.Errorf("no Jenkins credential selected in Jenkins setup")
	}
	entry, token, err := s.vault.GetByID(sid)
	if err != nil {
		if errors.Is(err, secrets.ErrVaultLocked) {
			return nil, model.SecretEntry{}, fmt.Errorf("Harbor Secrets vault is locked — unlock Secrets first")
		}
		return nil, model.SecretEntry{}, fmt.Errorf("jenkins Vault secret not found")
	}

	var proxyUser, proxyPass string
	if pid := strings.TrimSpace(proxySecretID); pid != "" {
		proxyEntry, proxyVal, pErr := s.vault.GetByID(pid)
		if pErr != nil {
			if errors.Is(pErr, secrets.ErrVaultLocked) {
				return nil, entry, fmt.Errorf("Harbor Secrets vault is locked — unlock Secrets first")
			}
			return nil, entry, fmt.Errorf("reverse proxy Vault secret not found")
		}
		proxyUser = proxyEntry.Username
		proxyPass = proxyVal
	}

	key := jenkinsClientFingerprint(entry, token, proxyUser, proxyPass, s.jenkinsHTTPClient)
	s.jenkinsClientMu.Lock()
	cached := s.jenkinsClient
	cachedKey := s.jenkinsClientKey
	s.jenkinsClientMu.Unlock()
	if cached != nil && cachedKey == key {
		return cached, entry, nil
	}

	client, err := jenkins.NewClient(jenkins.Credentials{
		BaseURL:       entry.URL,
		Username:      entry.Username,
		Token:         token,
		ProxyUsername: proxyUser,
		ProxyPassword: proxyPass,
	}, s.jenkinsHTTPClient)
	if err != nil {
		return nil, entry, err
	}

	s.jenkinsClientMu.Lock()
	s.jenkinsClientKey = key
	s.jenkinsClient = client
	s.jenkinsClientMu.Unlock()
	return client, entry, nil
}

func (s *Server) activeJenkinsClient() (*jenkins.Client, model.JenkinsConfig, error) {
	cfg := s.jenkinsCfg.Get()
	client, _, err := s.jenkinsClientForSecrets(cfg.SecretID, cfg.ProxySecretID)
	return client, cfg, err
}

func (s *Server) enrichJenkinsConfig(cfg model.JenkinsConfig) model.JenkinsConfig {
	if cfg.SecretID != "" {
		if entry, _, err := s.vault.GetByID(cfg.SecretID); err == nil {
			cfg.SecretKey = entry.Key
			cfg.ServerURL = entry.URL
		}
	}
	if cfg.ProxySecretID != "" {
		if entry, _, err := s.vault.GetByID(cfg.ProxySecretID); err == nil {
			cfg.ProxySecretKey = entry.Key
		}
	}
	return cfg
}

func (s *Server) resolveSecretPair(secretID, proxySecretID string) (string, string) {
	sid := strings.TrimSpace(secretID)
	pid := strings.TrimSpace(proxySecretID)
	if sid == "" {
		cfg := s.jenkinsCfg.Get()
		sid = cfg.SecretID
		if pid == "" {
			pid = cfg.ProxySecretID
		}
	}
	return sid, pid
}

func (s *Server) handleGetJenkinsConfig(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	cfg := s.enrichJenkinsConfig(s.jenkinsCfg.Get())
	writeJSON(w, http.StatusOK, cfg)
}

func (s *Server) handleSaveJenkinsConfig(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var in struct {
		SecretID      string                               `json:"secretId"`
		ProxySecretID string                               `json:"proxySecretId,omitempty"`
		RepoJobs      map[string][]model.JenkinsJobMapping `json:"repoJobs"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	saved, err := s.jenkinsCfg.Save(in.SecretID, in.ProxySecretID, in.RepoJobs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if saved.SecretID == "" {
		s.clearCachedJenkinsClient()
	}
	s.invalidateAllDeployCaches()
	writeJSON(w, http.StatusOK, s.enrichJenkinsConfig(saved))
}

func (s *Server) handleTestJenkins(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var in struct {
		SecretID      string `json:"secretId"`
		ProxySecretID string `json:"proxySecretId,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	sid, pid := s.resolveSecretPair(in.SecretID, in.ProxySecretID)
	client, entry, err := s.jenkinsClientForSecrets(sid, pid)
	if err != nil {
		writeJSON(w, http.StatusOK, model.JenkinsTestResult{
			OK:    false,
			URL:   entry.URL,
			Error: s.vault.Redact(err.Error()),
		})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	res := client.TestConnection(ctx)
	if res.Error != "" {
		res.Error = s.vault.Redact(res.Error)
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleListJenkinsJobs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	sid, pid := s.resolveSecretPair(
		r.URL.Query().Get("secretId"),
		r.URL.Query().Get("proxySecretId"),
	)
	client, _, err := s.jenkinsClientForSecrets(sid, pid)
	if err != nil {
		writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	jobs, err := client.ListJobs(ctx)
	if err != nil {
		writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
		return
	}
	if jobs == nil {
		jobs = []model.JenkinsJobSummary{}
	}
	writeJSON(w, http.StatusOK, jobs)
}

func (s *Server) handleDiscoverJenkins(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var in struct {
		SecretID      string   `json:"secretId"`
		ProxySecretID string   `json:"proxySecretId,omitempty"`
		Repos         []string `json:"repos"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	sid, pid := s.resolveSecretPair(in.SecretID, in.ProxySecretID)
	client, _, err := s.jenkinsClientForSecrets(sid, pid)
	if err != nil {
		writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	res, err := client.DiscoverMappings(ctx, in.Repos)
	if err != nil {
		writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
		return
	}
	writeJSON(w, http.StatusOK, res)
}
