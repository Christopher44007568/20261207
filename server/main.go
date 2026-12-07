// 内容哈希校验接口桩：为前端批量校验流程提供字段结构稳定的响应。
// 响应结构恒定：{"status": "...", "data": {"records": [...]}, "error": "..."}
// 通过 ?scenario=ok|empty|fail 区分正常、空态与故障三种场景。
package main

import (
	"encoding/json"
	"log"
	"net/http"
)

// Record 字段结构稳定：所有字段始终出现，缺省用零值而非省略。
type Record struct {
	ID        string `json:"id"`
	DependsOn string `json:"dependsOn"`
	Size      int    `json:"size"`
}

type RecordsData struct {
	Records []Record `json:"records"`
}

type Response struct {
	Status string      `json:"status"`
	Data   RecordsData `json:"data"`
	Error  string      `json:"error"`
}

func writeJSON(w http.ResponseWriter, code int, resp Response) {
	// 保证 records 至少为 []，空态不输出 null，保持结构稳定。
	if resp.Data.Records == nil {
		resp.Data.Records = []Record{}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Access-Control-Allow-Origin", "*")
	w.WriteHeader(code)
	if err := json.NewEncoder(w).Encode(resp); err != nil {
		log.Printf("encode response: %v", err)
	}
}

func hashRecordsHandler(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Query().Get("scenario") {
	case "empty":
		// 空态：结构完整、records 为空数组、error 为空串。
		writeJSON(w, http.StatusOK, Response{Status: "ok", Data: RecordsData{Records: []Record{}}, Error: ""})
	case "fail":
		// 故障态：status=error，error 给出原因，data 仍保持完整结构。
		writeJSON(w, http.StatusInternalServerError, Response{
			Status: "error",
			Data:   RecordsData{Records: []Record{}},
			Error:  "stub: simulated backend failure",
		})
	default:
		// 正常态：含依赖关系的批量记录，其中 dep-missing 依赖不存在的记录，
		// 用于验证前端“缺依赖只能等待/失败，不得伪造默认结果”。
		writeJSON(w, http.StatusOK, Response{
			Status: "ok",
			Data: RecordsData{Records: []Record{
				{ID: "rec-1", DependsOn: "", Size: 1024},
				{ID: "rec-2", DependsOn: "rec-1", Size: 4096},
				{ID: "rec-3", DependsOn: "rec-2", Size: 65536},
				{ID: "rec-4", DependsOn: "dep-missing", Size: 2048},
			}},
			Error: "",
		})
	}
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/hash-records", hashRecordsHandler)
	// 同时托管前端静态文件，便于一体化测试。
	mux.Handle("/", http.FileServer(http.Dir("web")))
	addr := ":8787"
	log.Printf("hash stub listening on %s", addr)
	log.Fatal(http.ListenAndServe(addr, mux))
}
