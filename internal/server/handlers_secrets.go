package server

import (
	"errors"
	"net/http"

	"harbor/internal/events"
	"harbor/internal/mcp"
	"harbor/internal/model"
	"harbor/internal/secrets"
)

func writeSecretError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, secrets.ErrVaultLocked):
		writeError(w, http.StatusLocked, err.Error())
	case errors.Is(err, secrets.ErrInvalidPassphrase):
		writeError(w, http.StatusUnauthorized, err.Error())
	case errors.Is(err, secrets.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, secrets.ErrDuplicateKey):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, secrets.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}

func (s *Server) broadcastSecretsUpdated() {
	if s.broker == nil {
		return
	}
	s.broker.Publish(events.Event{
		Type: "secrets.updated",
	})
}

func (s *Server) handleListSecrets(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"secrets":             []model.SecretEntry{},
			"keyBackend":          "unavailable",
			"locked":              false,
			"passphraseProtected": false,
		})
		return
	}
	envFilter := r.URL.Query().Get("env")
	writeJSON(w, http.StatusOK, map[string]any{
		"secrets":             s.vault.List(envFilter),
		"keyBackend":          s.vault.KeyBackend(),
		"locked":              s.vault.IsLocked(),
		"passphraseProtected": s.vault.PassphraseProtected(),
	})
}

func (s *Server) handleCreateSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	var in model.UpsertSecretInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	entry, err := s.vault.Create(in)
	if err != nil {
		writeSecretError(w, err)
		return
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusCreated, entry)
}

func (s *Server) handleUpdateSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	id := r.PathValue("id")
	var in model.UpdateSecretInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	entry, err := s.vault.Update(id, in)
	if err != nil {
		writeSecretError(w, err)
		return
	}
	if s.mcpHandler != nil {
		s.mcpHandler.RevokeSecretKeyGrants(entry.Key)
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusOK, entry)
}

func (s *Server) handleDeleteSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	id := r.PathValue("id")
	var deletedKey string
	if entry, _, getErr := s.vault.GetByID(id); getErr == nil {
		deletedKey = entry.Key
	}
	if err := s.vault.Delete(id); err != nil {
		writeSecretError(w, err)
		return
	}
	if s.mcpHandler != nil && deletedKey != "" {
		s.mcpHandler.RevokeSecretKeyGrants(deletedKey)
	}
	s.broadcastSecretsUpdated()
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRevealSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	id := r.PathValue("id")
	val, err := s.vault.Reveal(id)
	if err != nil {
		writeSecretError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"value": val,
	})
}

func (s *Server) handleUnlockSecrets(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	var in struct {
		Passphrase string `json:"passphrase"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.vault.Unlock(in.Passphrase); err != nil {
		writeSecretError(w, err)
		return
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusOK, map[string]any{
		"unlocked":            true,
		"keyBackend":          s.vault.KeyBackend(),
		"locked":              s.vault.IsLocked(),
		"passphraseProtected": s.vault.PassphraseProtected(),
	})
}

func (s *Server) handleLockSecrets(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	if err := s.vault.Lock(); err != nil {
		writeSecretError(w, err)
		return
	}
	s.clearCachedJenkinsClient()
	if s.mcpHandler != nil {
		s.mcpHandler.ClearAllSecretSessionState()
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusOK, map[string]any{
		"locked":              true,
		"keyBackend":          s.vault.KeyBackend(),
		"passphraseProtected": s.vault.PassphraseProtected(),
	})
}

func (s *Server) handleSetSecretsPassphrase(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	var in struct {
		CurrentPassphrase string `json:"currentPassphrase"`
		NewPassphrase     string `json:"newPassphrase"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.vault.SetPassphrase(in.CurrentPassphrase, in.NewPassphrase); err != nil {
		writeSecretError(w, err)
		return
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusOK, map[string]any{
		"keyBackend":          s.vault.KeyBackend(),
		"locked":              s.vault.IsLocked(),
		"passphraseProtected": s.vault.PassphraseProtected(),
	})
}

func (s *Server) handleRemoveSecretsPassphrase(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	var in struct {
		CurrentPassphrase string `json:"currentPassphrase"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.vault.RemovePassphrase(in.CurrentPassphrase); err != nil {
		writeSecretError(w, err)
		return
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusOK, map[string]any{
		"keyBackend":          s.vault.KeyBackend(),
		"locked":              s.vault.IsLocked(),
		"passphraseProtected": s.vault.PassphraseProtected(),
	})
}

func (s *Server) handleListSecretApprovals(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.mcpHandler == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"approvals": []model.SecretApprovalRequest{},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"approvals": s.mcpHandler.ListPendingApprovals(),
	})
}

func (s *Server) handleResolveSecretApproval(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.mcpHandler == nil {
		writeError(w, http.StatusServiceUnavailable, "mcp handler unavailable")
		return
	}
	id := r.PathValue("id")
	var in struct {
		Decision string `json:"decision"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	switch in.Decision {
	case mcp.ApprovalAllowOnce, mcp.ApprovalAllowSession, mcp.ApprovalDeny:
	default:
		writeError(w, http.StatusBadRequest, "decision must be allow_once, allow_session, or deny")
		return
	}
	if _, ok := s.mcpHandler.ResolveApproval(id, in.Decision); !ok {
		writeError(w, http.StatusNotFound, "approval request not found or already resolved")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"id":       id,
		"decision": in.Decision,
	})
}

func (s *Server) handleListSecretAudit(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault != nil && s.vault.IsLocked() {
		writeSecretError(w, secrets.ErrVaultLocked)
		return
	}
	if s.mcpHandler == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"entries": []model.SecretAuditEntry{},
		})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"entries": s.mcpHandler.ListSecretAudit(),
	})
}
