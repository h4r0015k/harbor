package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestHandleUI(t *testing.T) {
	srv, _ := newTestServer(t, "")
	srv.SetUI(fstest.MapFS{
		"index.html":        {Data: []byte("<!doctype html><html><body>Harbor App</body></html>")},
		"assets/app-abc.js": {Data: []byte("console.log('harbor');")},
		"robots.txt":        {Data: []byte("User-agent: *\n")},
		".gitkeep":          {Data: []byte("")},
		"sub/.env":          {Data: []byte("SECRET=1")},
	})

	t.Run("root serves index with no-cache", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("Cache-Control = %q, want no-cache", cc)
		}
		if ct := rec.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
			t.Fatalf("Content-Type = %q, want text/html", ct)
		}
		if !strings.Contains(rec.Body.String(), "Harbor App") {
			t.Fatalf("body missing index.html content: %q", rec.Body.String())
		}
	})

	t.Run("hashed asset gets immutable cache", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/assets/app-abc.js", nil)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
			t.Fatalf("Cache-Control = %q, want immutable", cc)
		}
		if !strings.Contains(rec.Body.String(), "console.log") {
			t.Fatalf("unexpected asset body: %q", rec.Body.String())
		}
	})

	t.Run("root static file gets no-cache", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/robots.txt", nil)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if cc := rec.Header().Get("Cache-Control"); cc != "no-cache" {
			t.Fatalf("Cache-Control = %q, want no-cache", cc)
		}
	})

	t.Run("SPA client route falls back to index", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/sessions/abc", nil)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if !strings.Contains(rec.Body.String(), "Harbor App") {
			t.Fatalf("SPA route did not return index.html: %q", rec.Body.String())
		}
	})

	t.Run("missing assets return 404 instead of index", func(t *testing.T) {
		for _, target := range []string{"/assets/missing.js", "/missing.css"} {
			req := httptest.NewRequest(http.MethodGet, target, nil)
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)

			if rec.Code != http.StatusNotFound {
				t.Fatalf("%s status = %d, want 404", target, rec.Code)
			}
		}
	})

	t.Run("dotfiles are blocked", func(t *testing.T) {
		for _, target := range []string{"/.gitkeep", "/sub/.env"} {
			req := httptest.NewRequest(http.MethodGet, target, nil)
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)

			if rec.Code != http.StatusNotFound {
				t.Fatalf("%s status = %d, want 404", target, rec.Code)
			}
		}
	})

	t.Run("unknown api ws mcp paths return 404 JSON", func(t *testing.T) {
		cases := []struct {
			method string
			path   string
		}{
			{http.MethodGet, "/api/unknown"},
			{http.MethodPost, "/api/unknown"},
			{http.MethodGet, "/ws/unknown"},
			{http.MethodGet, "/mcp/unknown"},
		}
		for _, tc := range cases {
			req := httptest.NewRequest(tc.method, tc.path, nil)
			rec := httptest.NewRecorder()
			srv.ServeHTTP(rec, req)

			if rec.Code != http.StatusNotFound {
				t.Fatalf("%s %s status = %d, want 404", tc.method, tc.path, rec.Code)
			}
			var payload map[string]string
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatalf("%s %s invalid JSON body %q: %v", tc.method, tc.path, rec.Body.String(), err)
			}
			if payload["error"] != "not found" {
				t.Fatalf("%s %s error = %q, want not found", tc.method, tc.path, payload["error"])
			}
		}
	})

	t.Run("non GET/HEAD on UI returns 405", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/", nil)
		rec := httptest.NewRecorder()
		srv.ServeHTTP(rec, req)

		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("status = %d, want 405", rec.Code)
		}
		if allow := rec.Header().Get("Allow"); allow != "GET, HEAD" {
			t.Fatalf("Allow = %q, want GET, HEAD", allow)
		}
	})
}

func TestHandleUINilFS(t *testing.T) {
	srv, _ := newTestServer(t, "")

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("GET / status = %d, want 503", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), "Harbor backend is running") {
		t.Fatalf("unexpected 503 body: %q", rec.Body.String())
	}

	healthReq := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	healthRec := httptest.NewRecorder()
	srv.ServeHTTP(healthRec, healthReq)

	if healthRec.Code != http.StatusOK {
		t.Fatalf("GET /api/health status = %d, want 200", healthRec.Code)
	}
}
