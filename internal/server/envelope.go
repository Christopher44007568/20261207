package server

import "themedev/internal/theme"

// Envelope is the single response shape every handler emits. Fields are
// documented in README.md so local tests can assert on them directly.
//
//	ok        - request succeeded and data is authoritative
//	requestID - echoes the client request id (empty when none was sent)
//	cancelled - the request was cancelled before it could commit
//	data      - success payload (theme, css, issues, ...)
//	error     - machine-readable failure code, empty on success
//	message   - human-readable failure detail
//	issues    - validation problems, present for 422 responses
type Envelope struct {
	OK        bool          `json:"ok"`
	RequestID string        `json:"requestId,omitempty"`
	Cancelled bool          `json:"cancelled,omitempty"`
	Data      any           `json:"data,omitempty"`
	Error     string        `json:"error,omitempty"`
	Message   string        `json:"message,omitempty"`
	Issues    []theme.Issue `json:"issues,omitempty"`
}

type themeData struct {
	Theme theme.Theme `json:"theme"`
	Valid bool        `json:"valid"`
}

type cssData struct {
	Theme theme.Theme `json:"theme"`
	CSS   string      `json:"css"`
}

type importRequest struct {
	RequestID string      `json:"requestId"`
	Theme     theme.Theme `json:"theme"`
}

type saveRequest struct {
	RequestID string      `json:"requestId"`
	Theme     theme.Theme `json:"theme"`
	// Fail forces the simulated remote save to fail, used by local tests to
	// prove that a failure receipt never renders as success.
	Fail bool `json:"fail,omitempty"`
}
