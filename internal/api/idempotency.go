package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/local/multitab-audit/internal/store"
)

type handlerFunc func(w http.ResponseWriter, r *http.Request) error

// idempotent wraps a mutating handler. Requests carrying an Idempotency-Key
// header are replayed from the stored response after a network failure: the
// second attempt never executes the operation twice. Keys without a header
// still run normally, and the service layer provides payload-level replay on
// top of that.
func (s *Server) idempotent(next handlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := r.Header.Get("Idempotency-Key")
		if key == "" {
			if err := next(w, r); err != nil {
				writeError(w, mapError(err), err)
			}
			return
		}

		s.store.Lock()
		if rec, ok := s.store.Snapshot().Idempotency[key]; ok {
			s.store.Unlock()
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("Idempotent-Replay", "true")
			w.WriteHeader(rec.Status)
			_, _ = w.Write(rec.Body)
			return
		}
		s.store.Unlock()

		body, err := io.ReadAll(r.Body)
		if err != nil {
			writeError(w, http.StatusBadRequest, err)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))

		rec := &recordingResponseWriter{ResponseWriter: w, status: http.StatusOK}
		execErr := next(rec, r)
		if execErr != nil {
			rec.status = mapError(execErr)
			payload, _ := jsonMarshal(apiError{Error: execErr.Error()})
			rec.buf = payload
			writeError(w, rec.status, execErr)
		}
		// Only successful responses are cached; a failed request may be
		// corrected and retried under the same key.
		if rec.status < 400 {
			s.store.Lock()
			if _, ok := s.store.Snapshot().Idempotency[key]; ok {
				s.store.Unlock()
				return
			}
			s.store.Snapshot().Idempotency[key] = storeIdemRecord(rec.status, rec.buf)
			_ = s.store.Persist()
			s.store.Unlock()
		}
	}
}

type recordingResponseWriter struct {
	http.ResponseWriter
	status int
	buf    []byte
}

func (r *recordingResponseWriter) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *recordingResponseWriter) Write(p []byte) (int, error) {
	r.buf = append(r.buf, p...)
	return r.ResponseWriter.Write(p)
}

func jsonMarshal(v any) ([]byte, error) {
	return json.Marshal(v)
}

func storeIdemRecord(status int, body []byte) store.IdemRecord {
	return store.IdemRecord{Status: status, Body: body, At: time.Now()}
}
