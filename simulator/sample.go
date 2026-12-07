package main

import "net/http"

// emptySamples 提供前后端对账用的空结果样例：结构齐全、数据为空，
// 便于前端在无冲突/无历史时校验渲染与字段对齐。
var emptySamples = map[string]any{
	"preferences": map[string]any{
		"version":         0,
		"fields":          map[string]any{},
		"historyReadOnly": false,
	},
	"conflicts": map[string]any{
		"conflicts": []any{},
		"note":      "无互斥字段时的空冲突列表样例",
	},
	"history": map[string]any{
		"readOnly": false,
		"entries":  []any{},
	},
	"mergeResult": map[string]any{
		"autoMerged": []any{},
		"conflicted": []any{},
		"keptSource": map[string]any{},
	},
}

// handleSamples GET /api/samples/empty 返回全部空结果样例；
// GET /api/samples/empty?name=conflicts 返回单一样例。
func (s *Server) handleSamples(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if name := r.URL.Query().Get("name"); name != "" {
		sample, ok := emptySamples[name]
		if !ok {
			http.Error(w, "unknown sample: "+name, http.StatusNotFound)
			return
		}
		writeJSON(w, http.StatusOK, sample)
		return
	}
	writeJSON(w, http.StatusOK, emptySamples)
}
