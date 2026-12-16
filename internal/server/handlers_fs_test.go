package server

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"

	"harbor/internal/model"
)

func TestHandleServeImage(t *testing.T) {
	srv, st := newTestServer(t, "")
	ts := httptest.NewServer(srv)
	defer ts.Close()

	dir := t.TempDir()
	// Minimal valid 1x1 PNG bytes
	pngBytes := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
		0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
		0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
		0x42, 0x60, 0x82,
	}

	shotsDir := filepath.Join(dir, "shots")
	if err := os.MkdirAll(shotsDir, 0o755); err != nil {
		t.Fatalf("mkdir shots: %v", err)
	}
	imgPath := filepath.Join(shotsDir, "v2.png")
	if err := os.WriteFile(imgPath, pngBytes, 0o644); err != nil {
		t.Fatalf("write image: %v", err)
	}
	txtPath := filepath.Join(shotsDir, "notes.txt")
	if err := os.WriteFile(txtPath, []byte("hello"), 0o644); err != nil {
		t.Fatalf("write text: %v", err)
	}

	agent, err := st.CreateAgent(model.CreateAgentInput{
		Name: "Shots",
		Cwd:  dir,
	})
	if err != nil {
		t.Fatalf("create agent: %v", err)
	}

	// 1. Serves absolute .png in TempDir
	resp, err := http.Get(ts.URL + "/api/fs/image?path=" + url.QueryEscape(imgPath))
	if err != nil {
		t.Fatalf("get absolute image: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for valid image, got %d", resp.StatusCode)
	}
	if resp.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("expected Cache-Control: no-store, got %q", resp.Header.Get("Cache-Control"))
	}

	// 2. Resolves relative path using agentId
	resp, err = http.Get(ts.URL + "/api/fs/image?path=" + url.QueryEscape("shots/v2.png") + "&agentId=" + url.QueryEscape(agent.ID))
	if err != nil {
		t.Fatalf("get relative image: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for relative image with agentId, got %d", resp.StatusCode)
	}

	// 3. Rejects non-image extension
	resp, err = http.Get(ts.URL + "/api/fs/image?path=" + url.QueryEscape(txtPath))
	if err != nil {
		t.Fatalf("get txt: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-image extension, got %d", resp.StatusCode)
	}

	// 4. Rejects .png symlink pointing to a non-image target
	linkPath := filepath.Join(shotsDir, "fake.png")
	if err := os.Symlink(txtPath, linkPath); err != nil {
		t.Fatalf("symlink fake.png: %v", err)
	}
	resp, err = http.Get(ts.URL + "/api/fs/image?path=" + url.QueryEscape(linkPath))
	if err != nil {
		t.Fatalf("get symlink fake.png: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for symlink to non-image file, got %d", resp.StatusCode)
	}

	// 5. Returns 404 for missing .png
	missingPath := filepath.Join(shotsDir, "missing.png")
	resp, err = http.Get(ts.URL + "/api/fs/image?path=" + url.QueryEscape(missingPath))
	if err != nil {
		t.Fatalf("get missing image: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for missing image, got %d", resp.StatusCode)
	}
}
