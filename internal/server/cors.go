package server

import (
	"net/http"
	"net/url"
	"os"
	"strings"
)

func allowedOrigin(origin string) bool {
	origin = strings.TrimSpace(origin)
	if origin == "" {
		return false
	}
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	if u.Scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "::1") {
		return true
	}
	if u.Scheme == "https" && (strings.EqualFold(u.Host, "h4r0015k.github.io") || strings.EqualFold(u.Host, "nikhilsahani.com")) {
		return true
	}
	normalized := strings.TrimRight(origin, "/")
	for _, entry := range strings.Split(os.Getenv("HARBOR_ALLOWED_ORIGINS"), ",") {
		candidate := strings.TrimRight(strings.TrimSpace(entry), "/")
		if candidate != "" && strings.EqualFold(candidate, normalized) {
			return true
		}
	}
	return false
}

func wsOriginPatterns() []string {
	patterns := []string{"localhost:*", "127.0.0.1:*", "[::1]:*", "h4r0015k.github.io", "nikhilsahani.com"}
	for _, entry := range strings.Split(os.Getenv("HARBOR_ALLOWED_ORIGINS"), ",") {
		candidate := strings.TrimSpace(entry)
		if candidate == "" {
			continue
		}
		if u, err := url.Parse(candidate); err == nil && u.Host != "" {
			patterns = append(patterns, u.Host)
		}
	}
	return patterns
}

func applyCORS(w http.ResponseWriter, r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return false
	}
	if !allowedOrigin(origin) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			writeError(w, http.StatusForbidden, "origin not allowed")
			return true
		}
		return false
	}
	w.Header().Set("Access-Control-Allow-Origin", origin)
	w.Header().Add("Vary", "Origin")
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
	if strings.EqualFold(r.Header.Get("Access-Control-Request-Private-Network"), "true") {
		w.Header().Set("Access-Control-Allow-Private-Network", "true")
	}
	if r.Method == http.MethodOptions {
		w.Header().Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return true
	}
	return false
}
