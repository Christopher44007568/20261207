// Package web embeds the debugger single-page application into the Go binary.
package web

import "embed"

//go:embed index.html styles.css favicon.svg js
var assets embed.FS

// Assets returns the embedded filesystem rooted at the web directory.
func Assets() embed.FS { return assets }
