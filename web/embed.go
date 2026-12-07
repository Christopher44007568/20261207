// Package web 通过 go:embed 打包前端工作台，使 Go 桩二进制自包含。
package web

import "embed"

// Assets 包含 index.html、styles.css 与 js/ 下的原生 ES Module。
//
//go:embed index.html styles.css js
var Assets embed.FS
