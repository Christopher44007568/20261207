.PHONY: all build test vet node-test verify run fmt

all: build

build:
	go build -o bin/tableguard ./cmd/tableguard

run:
	go run ./cmd/tableguard -addr :18055

fmt:
	gofmt -w .

vet:
	go vet ./...

test:
	go test ./... -count=1

node-test:
	node --test

verify: fmt vet test node-test
	bash scripts/verify.sh
