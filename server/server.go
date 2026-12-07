package server

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"strings"
	"sync"
	"time"
)

//go:embed web
var webAssets embed.FS

// Server 持有图片字节缓存与清单生成时间，所有数据本地生成，无外部依赖。
type Server struct {
	mux         *http.ServeMux
	blocked     *http.Client
	generatedAt time.Time

	cacheMu sync.RWMutex
	cache   map[string][]byte
}

func New() *Server {
	s := &Server{
		mux:         http.NewServeMux(),
		blocked:     BlockingClient(),
		generatedAt: time.Now().UTC(),
		cache:       make(map[string][]byte),
	}
	s.routes()
	return s
}

func (s *Server) Handler() http.Handler {
	return s.mux
}

// BlockedClient 暴露给测试，验证外网访问确实在拨号层被拦截。
func (s *Server) BlockedClient() *http.Client {
	return s.blocked
}

func (s *Server) routes() {
	s.mux.HandleFunc("/api/manifest", s.handleManifest)
	s.mux.HandleFunc("/images/", s.handleImage)

	webRoot, err := fs.Sub(webAssets, "web")
	if err != nil {
		panic(err)
	}
	s.mux.Handle("/", http.FileServer(http.FS(webRoot)))
}

func (s *Server) handleManifest(w http.ResponseWriter, r *http.Request) {
	batchID := r.URL.Query().Get("batch")
	if batchID == "" {
		batchID = "alpha"
	}
	manifest, err := buildManifest(batchID, s.generatedAt)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err := json.NewEncoder(w).Encode(manifest); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

func (s *Server) handleImage(w http.ResponseWriter, r *http.Request) {
	manifest, err := s.manifestForPath(r.URL.Path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	var matched Source
	for _, source := range manifest.Sources {
		if source.URL == r.URL.Path {
			matched = source
			break
		}
	}
	if matched.WantStatus != 0 {
		http.Error(w, "模拟的损坏图片来源", matched.WantStatus)
		return
	}

	_, spec, found := s.lookupSpec(r.URL.Path)
	if !found {
		http.NotFound(w, r)
		return
	}
	data, err := s.imageBytes(matched.ID, spec)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write(data)
}

// manifestForPath 根据图片路径中的批次前缀找到对应清单，
// 损坏来源（<batch>-broken.png）也必须能命中清单而不是 404。
func (s *Server) manifestForPath(path string) (Manifest, error) {
	for batchID := range batchImageSpecs {
		prefix := "/images/" + batchID + "-"
		if strings.HasPrefix(path, prefix) {
			return buildManifest(batchID, s.generatedAt)
		}
	}
	return Manifest{}, fs.ErrNotExist
}

// lookupSpec 把 /images/<batch>-<index>.png 映射回批次与图片规格。
func (s *Server) lookupSpec(path string) (string, imageSpec, bool) {
	for batchID, specs := range batchImageSpecs {
		for index, spec := range specs {
			expected := fmt.Sprintf("/images/%s-%d.png", batchID, index)
			if path == expected {
				return batchID, spec, true
			}
		}
	}
	return "", imageSpec{}, false
}

func (s *Server) imageBytes(id string, spec imageSpec) ([]byte, error) {
	s.cacheMu.RLock()
	data, ok := s.cache[id]
	s.cacheMu.RUnlock()
	if ok {
		return data, nil
	}

	data, err := generatePNG(spec.width, spec.height, spec.seed)
	if err != nil {
		return nil, err
	}

	s.cacheMu.Lock()
	s.cache[id] = data
	s.cacheMu.Unlock()
	return data, nil
}
