package web

import "embed"

// FS embeds the static demo assets so the Go test endpoint serves the
// virtualized table page from a single compiled binary.
//
//go:embed index.html styles.css guard-core.js table.js app.js
var FS embed.FS
