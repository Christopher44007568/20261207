.PHONY: run test check

run:
	go run .

test:
	go test ./...

check:
	gofmt -w main.go internal/mockapi/*.go
	go vet ./...
	go test ./...
