package server

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"harbor/internal/model"
)

func TestHandleSendPromptSubmitFalse(t *testing.T) {
	srv, st := newTestServer(t, "")
	ag, err := st.CreateAgent(model.CreateAgentInput{
		Name: "stage-agent",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	submitFalse := false
	rec := doJSON(t, srv, http.MethodPost, "/api/agents/"+ag.ID+"/prompt", map[string]any{
		"prompt": "staged line 1\nstaged line 2",
		"submit": submitFalse,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /prompt submit=false status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	updated, ok := st.GetAgent(ag.ID)
	if !ok {
		t.Fatalf("GetAgent failed")
	}
	if updated.Status == model.AgentStatusWorking {
		t.Fatalf("expected submit=false not to mark agent working")
	}
}

func TestHandleUploadAttachment(t *testing.T) {
	srv, st := newTestServer(t, "")
	ag, err := st.CreateAgent(model.CreateAgentInput{
		Name: "attach-agent",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	uploadBytes := func(filename string, data []byte) *httptest.ResponseRecorder {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, fErr := mw.CreateFormFile("file", filename)
		if fErr != nil {
			t.Fatalf("CreateFormFile: %v", fErr)
		}
		_, _ = fw.Write(data)
		_ = mw.Close()

		req := httptest.NewRequest(http.MethodPost, "/api/agents/"+ag.ID+"/attachments", &buf)
		req.Header.Set("Content-Type", mw.FormDataContentType())
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)
		return rec
	}

	// Reject plain text masquerading as png.
	badRec := uploadBytes("evil.png", []byte("not a real png file"))
	if badRec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("invalid mime upload status = %d, want 415 (body=%s)", badRec.Code, badRec.Body.String())
	}

	// Minimal valid PNG header + IHDR + IEND bytes detected by http.DetectContentType as image/png.
	minimalPNG := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
		0xde,
	}
	okRec := uploadBytes("screen.png", minimalPNG)
	if okRec.Code != http.StatusCreated {
		t.Fatalf("valid PNG upload status = %d, want 201 (body=%s)", okRec.Code, okRec.Body.String())
	}
	var resp struct {
		Path     string `json:"path"`
		Name     string `json:"name"`
		Size     int    `json:"size"`
		MimeType string `json:"mimeType"`
	}
	if err := json.Unmarshal(okRec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode upload resp: %v", err)
	}
	if resp.MimeType != "image/png" || resp.Size != len(minimalPNG) || !strings.HasSuffix(resp.Path, ".png") {
		t.Fatalf("unexpected upload response: %+v", resp)
	}
	t.Cleanup(func() { _ = os.RemoveAll(filepath.Dir(resp.Path)) })
	if _, err := os.Stat(resp.Path); err != nil {
		t.Fatalf("uploaded file missing on disk: %v", err)
	}
}

func TestHandleSearchAgentFilesSkipsIgnoredDirs(t *testing.T) {
	srv, st := newTestServer(t, "")
	root := t.TempDir()
	for _, rel := range []string{
		"src/app.tsx",
		"src/app_helper.ts",
		".git/config",
		"node_modules/pkg/app.js",
	} {
		full := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", rel, err)
		}
		if err := os.WriteFile(full, []byte("x"), 0o644); err != nil {
			t.Fatalf("write %s: %v", rel, err)
		}
	}

	ag, err := st.CreateAgent(model.CreateAgentInput{
		Name: "files-agent",
		Cwd:  root,
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	rec := doJSON(t, srv, http.MethodGet, "/api/agents/"+ag.ID+"/files?q=app", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /files status = %d, want 200", rec.Code)
	}
	var matches []agentFileMatch
	if err := json.Unmarshal(rec.Body.Bytes(), &matches); err != nil {
		t.Fatalf("decode /files response: %v", err)
	}
	if len(matches) != 2 {
		t.Fatalf("expected 2 non-ignored matches, got %+v", matches)
	}
	for _, m := range matches {
		if strings.Contains(m.Path, ".git") || strings.Contains(m.Path, "node_modules") {
			t.Fatalf("ignored dir leaked into /files search: %+v", m)
		}
	}

	// Verify parent folder container is skipped when a specific repo target is attached.
	parent := t.TempDir()
	childRepo := filepath.Join(parent, "repo-a")
	siblingRepo := filepath.Join(parent, "sibling-b")
	for _, rel := range []string{"src/match.go"} {
		for _, base := range []string{childRepo, siblingRepo} {
			full := filepath.Join(base, rel)
			if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
				t.Fatalf("mkdir %s: %v", full, err)
			}
			if err := os.WriteFile(full, []byte("package p\n"), 0o644); err != nil {
				t.Fatalf("write %s: %v", full, err)
			}
		}
	}
	scopedAg, err := st.CreateAgent(model.CreateAgentInput{
		Name: "scoped-files-agent",
		Cwd:  parent,
		Targets: []model.CreateTargetInput{
			{Name: "ws", Path: parent, Kind: model.TargetKindFolder},
			{Name: "repo-a", Path: childRepo, Kind: model.TargetKindRepo},
		},
	})
	if err != nil {
		t.Fatalf("CreateAgent scoped: %v", err)
	}
	scopedRec := doJSON(t, srv, http.MethodGet, "/api/agents/"+scopedAg.ID+"/files?q=match", nil)
	if scopedRec.Code != http.StatusOK {
		t.Fatalf("GET scoped /files status = %d", scopedRec.Code)
	}
	var scopedMatches []agentFileMatch
	if err := json.Unmarshal(scopedRec.Body.Bytes(), &scopedMatches); err != nil {
		t.Fatalf("decode scoped /files response: %v", err)
	}
	if len(scopedMatches) != 1 || scopedMatches[0].TargetName != "repo-a" || scopedMatches[0].Path != "src/match.go" {
		t.Fatalf("expected only child repo-a match without sibling leak, got %+v", scopedMatches)
	}
}
