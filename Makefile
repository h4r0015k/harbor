.PHONY: ui build test run clean

ui:
	cd web && npm run build:embed

build: ui
	go build -o harbor ./cmd/harbor

test:
	go test -race ./...
	cd web && npm run typecheck

run: build
	./harbor

clean:
	rm -f harbor
	find internal/webui/dist -mindepth 1 ! -name '.gitkeep' -delete
