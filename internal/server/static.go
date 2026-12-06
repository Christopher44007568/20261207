package server

import (
	"io/fs"

	rootassets "themedev"
)

func staticFileSystem() fs.FS {
	return rootassets.WebFS()
}
