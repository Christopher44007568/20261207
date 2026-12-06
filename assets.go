package rootassets

import (
	"embed"
	"io/fs"
)

//go:embed all:web
var webAssets embed.FS

// WebFS returns the embedded editor files rooted at the web directory.
func WebFS() fs.FS {
	sub, err := fs.Sub(webAssets, "web")
	if err != nil {
		panic(err)
	}
	return sub
}
