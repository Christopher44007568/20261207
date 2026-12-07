package web

import "embed"

// FS 内嵌缓存清理预览器界面，使编译后的服务在任意工作目录都可打开。
//
//go:embed index.html styles.css app.js
var FS embed.FS
