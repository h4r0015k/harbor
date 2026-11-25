package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"harbor/internal/events"
	"harbor/internal/server"
	"harbor/internal/store"
)

func defaultDataPath() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ".harbor/state.json"
	}
	return filepath.Join(home, ".harbor", "state.json")
}

func expandHome(p string) string {
	if p == "" || !strings.HasPrefix(p, "~/") {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return p
	}
	return filepath.Join(home, strings.TrimPrefix(p, "~/"))
}

func main() {
	addr := flag.String("addr", "127.0.0.1:7777", "listen address")
	dataPath := flag.String("data", defaultDataPath(), "path to JSON state file (empty for in-memory)")
	demo := flag.Bool("demo", false, "seed sample agents, diffs, plans, and issues if state is empty")
	flag.Parse()

	st, err := store.New(expandHome(*dataPath))
	if err != nil {
		log.Fatalf("init store: %v", err)
	}
	if *demo {
		if err := st.SeedDemoIfEmpty(); err != nil {
			log.Fatalf("seed demo data: %v", err)
		}
	}

	broker := events.NewBroker()
	srv := server.New(st, broker)

	// No global WriteTimeout because SSE /api/events connections stay open indefinitely.
	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           srv,
		ReadHeaderTimeout: 5 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("harbor listening on http://%s (demo=%v)", *addr, *demo)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("http server: %v", err)
		}
	}()

	<-ctx.Done()
	log.Printf("shutting down harbor...")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown error: %v", err)
	}
}
