VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo "")
BUILD_DATE ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS := -s -w -X harbor/internal/version.Version=$(VERSION) -X harbor/internal/version.Commit=$(COMMIT) -X harbor/internal/version.BuildDate=$(BUILD_DATE)

.PHONY: ui build test run clean

ui:
	cd web && VITE_APP_VERSION=$(VERSION) npm run build:embed

build: ui
	go build -ldflags "$(LDFLAGS)" -o harbor ./cmd/harbor

test:
	go test -race ./...
	cd web && npm run typecheck

run: build
	./harbor

clean:
	rm -f harbor
	find internal/webui/dist -mindepth 1 ! -name '.gitkeep' -delete
