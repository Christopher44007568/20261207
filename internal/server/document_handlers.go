package server

import (
	"net/http"

	"readingmarker/internal/document"
)

type editDocumentRequest struct {
	Ops []document.Op `json:"ops"`
}

func (s *Server) editDocument(w http.ResponseWriter, r *http.Request) {
	var request editDocumentRequest
	if err := decodeBody(r, &request); err != nil {
		writeAPIError(w, http.StatusBadRequest, "INVALID_BODY", err.Error())
		return
	}
	if len(request.Ops) == 0 {
		writeAPIError(w, http.StatusBadRequest, "EMPTY_OPS", "至少需要一个文档编辑操作")
		return
	}
	report, err := s.store.ApplyDocumentOps(request.Ops)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"report":   report,
		"document": s.store.Document(),
		"state":    s.store.Snapshot(),
	})
}

func (s *Server) deleteParagraph(w http.ResponseWriter, r *http.Request) {
	paragraphID := r.PathValue("paragraphId")
	report, err := s.store.ApplyDocumentOps([]document.Op{{Type: "delete", ParagraphID: paragraphID}})
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"report":   report,
		"document": s.store.Document(),
		"pending":  s.store.Pending(),
	})
}

type importLegacyRequest struct {
	References []document.LegacyReference `json:"references"`
}

func (s *Server) importLegacy(w http.ResponseWriter, r *http.Request) {
	var request importLegacyRequest
	_ = decodeBody(r, &request)
	references := request.References
	if len(references) == 0 {
		references = demoLegacyReferences()
	}
	report, pending, err := s.store.ImportLegacy(references)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"report":  report,
		"pending": pending,
		"state":   s.store.Snapshot(),
	})
}

func demoLegacyReferences() []document.LegacyReference {
	return []document.LegacyReference{
		{
			ID:     "legacy:fp-1001",
			Status: "read",
			Text:   "对于来自旧版本、按位置编号保存的标记，重映射器先用稳定身份精确匹配；身份缺失时再用归一化内容指纹在新文档中寻找唯一落点。",
			Note:   "旧版位置编号 11，内容指纹唯一",
		},
		{
			ID:     "legacy:lost-9001",
			Status: "review",
			Text:   "这段旧版复核说明对应的段落已在新版本中删除，并且没有任何内容指纹相同的候选段落。",
			Note:   "旧版位置编号 9001，无法定位",
		},
	}
}
