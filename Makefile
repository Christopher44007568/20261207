.PHONY: build test race run vet fmt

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
	go run ./cmd/auditd -addr 127.0.0.1:8080 -state data/state.json
