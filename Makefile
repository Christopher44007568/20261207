.PHONY: run build vet test-go test-js test e2e clean

run:
	go run ./cmd/arbserver -addr 127.0.0.1:18047 -web ./web

build:
	go build -o bin/arbserver ./cmd/arbserver

vet:
	go vet ./...

test-go:
	go test -race -count=1 ./...

test-js:
	node --test web/test/engine.test.mjs web/test/race.test.mjs

test: test-go test-js

e2e:
	node scripts/e2e.mjs

clean:
	rm -rf bin
