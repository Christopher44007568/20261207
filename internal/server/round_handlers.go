package server

import (
	"encoding/json"
	"net/http"

	"focusoutline/internal/focusround"
)

func roundHTTPStatus(code string) int {
	switch code {
	case "ROUND_NOT_FOUND":
		return http.StatusNotFound
	case "UNKNOWN_SEQ", "BAD_JSON":
		return http.StatusBadRequest
	case "ROUND_NOT_FAILED":
		return http.StatusConflict
	default:
		// Injected mock exceptions are upstream-style failures with reasons.
		return http.StatusBadGateway
	}
}

func (s *Server) handleRoundConfigGet(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.rounds.ConfigSnapshot())
}

func (s *Server) handleRoundConfigSet(w http.ResponseWriter, r *http.Request) {
	var cfg focusround.Config
	if !decodeBody(w, r, &cfg) {
		return
	}
	writeJSON(w, http.StatusOK, s.rounds.UpdateConfig(cfg))
}

func (s *Server) handleRoundCreate(w http.ResponseWriter, r *http.Request) {
	var req focusround.CreateRequest
	if !decodeBody(w, r, &req) {
		return
	}
	round := s.rounds.CreateRound(req)
	writeJSON(w, http.StatusCreated, round)
}

func (s *Server) handleRoundList(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"rounds": s.rounds.ListRounds()})
}

func (s *Server) handleRoundGet(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	round, ok := s.rounds.GetRound(id)
	if !ok {
		writeAPIError(w, http.StatusNotFound, &focusround.APIError{
			Code: "ROUND_NOT_FOUND", Message: "焦点轮不存在",
			Reason: "roundId 未登记或服务已重启（mock 台账仅存内存）", Coordinate: "focus-rounds/" + id,
		})
		return
	}
	writeJSON(w, http.StatusOK, round)
}

func (s *Server) handleRoundOp(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req focusround.OpRequest
	if !decodeBody(w, r, &req) {
		return
	}
	round, op, apiErr := s.rounds.SubmitOp(id, req)
	if apiErr != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(roundHTTPStatus(apiErr.Code))
		_ = json.NewEncoder(w).Encode(map[string]any{"error": apiErr, "round": round, "op": op})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "round": round, "op": op})
}

func (s *Server) handleRoundRecover(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var req focusround.RecoverRequest
	if r.Body != nil {
		_ = decodeBody(w, r, &req)
	}
	round, apiErr := s.rounds.Recover(id, req)
	if apiErr != nil {
		writeAPIError(w, roundHTTPStatus(apiErr.Code), apiErr)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "round": round})
}

func (s *Server) handleLedger(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ledger": s.rounds.Ledger()})
}
