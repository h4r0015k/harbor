package server

import (
	"io/fs"
	"net/http"
	"path"
	"strings"
)

const noUIHTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Harbor Daemon</title></head>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:64px auto;padding:0 20px;line-height:1.5;color:#222">
  <h1>Harbor backend is running</h1>
  <p>This binary was built without an embedded frontend bundle.</p>
  <p>Run <code>make build</code> to bundle the web UI, or start the Vite dev server on <code>http://127.0.0.1:5173</code>.</p>
</body>
</html>
`

// SetUI configures the filesystem used to serve the single-page web UI.
func (s *Server) SetUI(fsys fs.FS) {
	s.uiFS = fsys
}

func isBackendNamespace(p string) bool {
	return p == "/api" || strings.HasPrefix(p, "/api/") ||
		p == "/ws" || strings.HasPrefix(p, "/ws/") ||
		p == "/mcp" || strings.HasPrefix(p, "/mcp/")
}

func hasHiddenSegment(rel string) bool {
	if rel == "" {
		return false
	}
	for _, seg := range strings.Split(rel, "/") {
		if strings.HasPrefix(seg, ".") && seg != "." {
			return true
		}
	}
	return false
}

func (s *Server) handleUI(w http.ResponseWriter, r *http.Request) {
	if isBackendNamespace(r.URL.Path) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if s.uiFS == nil {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusServiceUnavailable)
		if r.Method == http.MethodGet {
			_, _ = w.Write([]byte(noUIHTML))
		}
		return
	}

	clean := path.Clean("/" + r.URL.Path)
	rel := strings.TrimPrefix(clean, "/")
	if hasHiddenSegment(rel) {
		http.NotFound(w, r)
		return
	}

	if rel != "" && rel != "." {
		if info, err := fs.Stat(s.uiFS, rel); err == nil && !info.IsDir() {
			if strings.HasPrefix(rel, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			http.ServeFileFS(w, r, s.uiFS, rel)
			return
		}
		if strings.HasPrefix(rel, "assets/") || path.Ext(rel) != "" {
			http.NotFound(w, r)
			return
		}
	}

	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFileFS(w, r, s.uiFS, "index.html")
}
