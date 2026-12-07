package mockbackend

import "time"

// SeedDemoData prepares the version-conflict record and arms the one-time
// timeout used by the deterministic queue narrative.
func SeedDemoData(s *Server) {
	s.SeedRecord(Record{
		ID:      "rec-invoice-001",
		Version: 3,
		Data: map[string]any{
			"number": "INV-2026-0043",
			"status": "issued",
			"owner":  "财务工作台",
		},
	})
	s.ArmTimeoutOnce("op-demo-timeout-edit", 40*time.Millisecond)
}
