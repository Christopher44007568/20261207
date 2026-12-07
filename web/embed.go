// Package web embeds the zero-dependency editor frontend and the shared
// target catalog so the Go binary is the only artifact needed to run.
package web

import "embed"

// FS contains index.html, normal.html, catalog.json, styles.css, normal.css
// and every JS module under js/.
//
//go:embed index.html normal.html normal.js catalog.json styles.css normal.css
//go:embed js/*.js
var FS embed.FS
