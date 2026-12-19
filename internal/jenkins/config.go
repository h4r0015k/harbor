package jenkins

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"harbor/internal/model"
)

type persistedConfig struct {
	SecretID      string                               `json:"secretId"`
	ProxySecretID string                               `json:"proxySecretId,omitempty"`
	RepoJobs      map[string][]model.JenkinsJobMapping `json:"repoJobs"`
}

// ConfigStore persists Jenkins credential references and repo -> environment job mappings.
type ConfigStore struct {
	mu       sync.RWMutex
	filePath string
	cfg      persistedConfig
}

// NewConfigStore creates a ConfigStore backed by <dataDir>/jenkins.json (or memory if dataDir is empty).
func NewConfigStore(dataDir string) (*ConfigStore, error) {
	cs := &ConfigStore{
		cfg: persistedConfig{
			RepoJobs: make(map[string][]model.JenkinsJobMapping),
		},
	}
	if strings.TrimSpace(dataDir) != "" {
		cs.filePath = filepath.Join(dataDir, "jenkins.json")
		if err := cs.load(); err != nil {
			return nil, err
		}
	}
	return cs, nil
}

func (s *ConfigStore) load() error {
	raw, err := os.ReadFile(s.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return nil
	}
	var parsed persistedConfig
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return err
	}
	s.cfg = normalizePersistedConfig(parsed.SecretID, parsed.ProxySecretID, parsed.RepoJobs)
	return nil
}

func normalizePersistedConfig(secretID, proxySecretID string, repoJobs map[string][]model.JenkinsJobMapping) persistedConfig {
	out := persistedConfig{
		SecretID:      strings.TrimSpace(secretID),
		ProxySecretID: strings.TrimSpace(proxySecretID),
		RepoJobs:      make(map[string][]model.JenkinsJobMapping, len(repoJobs)),
	}
	for repo, rows := range repoJobs {
		repoKey := strings.TrimSpace(repo)
		if repoKey == "" {
			continue
		}
		cleanRows := make([]model.JenkinsJobMapping, 0, len(rows))
		for _, row := range rows {
			env := strings.TrimSpace(row.Environment)
			job := strings.Trim(strings.TrimSpace(row.JobPath), "/")
			buildJob := strings.Trim(strings.TrimSpace(row.BuildJobPath), "/")
			pipelineName := strings.TrimSpace(row.PipelineName)
			if env == "" || ValidateJobPath(job) != nil {
				continue
			}
			if buildJob != "" && ValidateJobPath(buildJob) != nil {
				continue
			}
			cleanRows = append(cleanRows, model.JenkinsJobMapping{
				Environment:  env,
				JobPath:      job,
				BuildJobPath: buildJob,
				PipelineName: pipelineName,
				Protected:    row.Protected,
			})
		}
		if len(cleanRows) > 0 {
			out.RepoJobs[repoKey] = cleanRows
		}
	}
	return out
}

func cloneRepoJobs(in map[string][]model.JenkinsJobMapping) map[string][]model.JenkinsJobMapping {
	out := make(map[string][]model.JenkinsJobMapping, len(in))
	for k, v := range in {
		cp := make([]model.JenkinsJobMapping, len(v))
		copy(cp, v)
		out[k] = cp
	}
	return out
}

// Get returns a defensive copy of the current Jenkins configuration.
func (s *ConfigStore) Get() model.JenkinsConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return model.JenkinsConfig{
		SecretID:      s.cfg.SecretID,
		ProxySecretID: s.cfg.ProxySecretID,
		RepoJobs:      cloneRepoJobs(s.cfg.RepoJobs),
	}
}

// Save replaces and atomically persists the Jenkins configuration.
func (s *ConfigStore) Save(secretID, proxySecretID string, repoJobs map[string][]model.JenkinsJobMapping) (model.JenkinsConfig, error) {
	next := normalizePersistedConfig(secretID, proxySecretID, repoJobs)

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.filePath != "" {
		if err := os.MkdirAll(filepath.Dir(s.filePath), 0o700); err != nil {
			return model.JenkinsConfig{}, err
		}
		raw, err := json.MarshalIndent(next, "", "  ")
		if err != nil {
			return model.JenkinsConfig{}, err
		}
		tmp := s.filePath + ".tmp"
		if err := os.WriteFile(tmp, raw, 0o600); err != nil {
			return model.JenkinsConfig{}, err
		}
		if err := os.Rename(tmp, s.filePath); err != nil {
			_ = os.Remove(tmp)
			return model.JenkinsConfig{}, err
		}
	}
	s.cfg = next
	return model.JenkinsConfig{
		SecretID:      s.cfg.SecretID,
		ProxySecretID: s.cfg.ProxySecretID,
		RepoJobs:      cloneRepoJobs(s.cfg.RepoJobs),
	}, nil
}

// JobsForRepo returns mapped environment jobs for the repository (case-insensitive).
func (s *ConfigStore) JobsForRepo(repo string) []model.JenkinsJobMapping {
	trimmed := strings.TrimSpace(repo)
	if trimmed == "" {
		return nil
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	for k, rows := range s.cfg.RepoJobs {
		if strings.EqualFold(k, trimmed) {
			out := make([]model.JenkinsJobMapping, len(rows))
			copy(out, rows)
			return out
		}
	}
	return nil
}

// FindJobForRepo checks whether jobPath is mapped as either a deploy job or build job for repo.
func (s *ConfigStore) FindJobForRepo(repo, jobPath string) (model.JenkinsJobMapping, bool) {
	target := strings.Trim(strings.TrimSpace(jobPath), "/")
	if target == "" {
		return model.JenkinsJobMapping{}, false
	}
	for _, row := range s.JobsForRepo(repo) {
		if strings.EqualFold(row.JobPath, target) || (row.BuildJobPath != "" && strings.EqualFold(row.BuildJobPath, target)) {
			return row, true
		}
	}
	return model.JenkinsJobMapping{}, false
}
