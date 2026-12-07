package dsdswitch

import (
	"embed"
	"io/fs"
)

//go:embed web/index.html
//go:embed web/js
//go:embed web/styles
var webAssets embed.FS

// WebFS returns the embedded static site rooted at the web directory.
func WebFS() fs.FS {
	sub, err := fs.Sub(webAssets, "web")
	if err != nil {
		panic(err)
	}
	return sub
}
