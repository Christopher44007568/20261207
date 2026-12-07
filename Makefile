.PHONY: fmt vet test race web-test build run mock check

GOCACHE ?= /tmp/offlinequeue-gocache
GOMODCACHE ?= /tmp/offlinequeue-gomodcache
export GOCACHE GOMODCACHE

fmt:
	gofmt -w cmd internal web/embed.go

vet:
	go vet ./...

test:
	go test ./... -count=1

race:
	go test -race ./... -count=1

web-test:
	cd web && npm test

build:
	go build ./...

run:
	go run ./cmd/offlinequeue -addr 127.0.0.1:18043 -data-dir ./data

mock:
	go run ./cmd/mockserver -addr 127.0.0.1:18044

check: fmt vet test web-test
