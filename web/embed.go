package web

import "embed"

// FS contains the native browser console served by the Go process.
//
//go:embed index.html styles.css app.js stage.js api.js render.js stage-lab.js
var FS embed.FS
