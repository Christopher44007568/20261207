package server

import (
	"net/http"
)

type createCheckpointRequest struct {
	Label string `json:"label"`
}

func (s *Server) createCheckpoint(w http.ResponseWriter, r *http.Request) {
	var request createCheckpointRequest
	_ = decodeBody(r, &request)
	checkpoint, err := s.store.CreateCheckpoint(request.Label)
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"checkpoint": checkpoint, "checkpoints": s.store.ListCheckpoints()})
}

func (s *Server) listCheckpoints(w http.ResponseWriter, r *http.Request) {
	checkpoints := s.store.ListCheckpoints()
	writeJSON(w, http.StatusOK, map[string]any{"checkpoints": checkpoints, "count": len(checkpoints)})
}

func (s *Server) rollbackCheckpoint(w http.ResponseWriter, r *http.Request) {
	record, checkpoint, err := s.store.RollbackCheckpoint(r.PathValue("id"))
	if err != nil {
		writeDomainError(w, err)
		return
	}
	if err := s.persist(); err != nil {
		writeAPIError(w, http.StatusInternalServerError, "PERSIST_FAILED", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"rollback":    record,
		"checkpoint":  checkpoint,
		"checkpoints": s.store.ListCheckpoints(),
		"rollbacks":   s.store.Rollbacks(),
		"state":       s.store.Snapshot(),
		"pending":     s.store.Pending(),
	})
}

func (s *Server) listRollbacks(w http.ResponseWriter, r *http.Request) {
	rollbacks := s.store.Rollbacks()
	writeJSON(w, http.StatusOK, map[string]any{"rollbacks": rollbacks, "count": len(rollbacks)})
}
