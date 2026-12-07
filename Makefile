.PHONY: build test race vet fmt run

build:
	go build ./...

test:
	go test ./...

race:
	go test -race ./...

vet:
	go vet ./...

fmt:
	gofmt -w .

run:
	go run ./cmd/merged -addr 127.0.0.1:8080 -state data/state.json
