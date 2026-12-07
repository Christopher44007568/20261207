package main

import "strings"
import "testing"

func TestEmbeddedConsole(t *testing.T) {
	if len(indexHTML) == 0 {
		t.Fatal("web/index.html must be embedded into the binary")
	}
	content := string(indexHTML)
	for _, want := range []string{"分页缓存版本管理器", "/api/pages", "/api/batches", "/api/checkpoints"} {
		if !strings.Contains(content, want) {
			t.Fatalf("embedded console missing %q", want)
		}
	}
}
