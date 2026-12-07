package arbitration

import "time"

// Record is one arbitration decision produced by the page and confirmed by
// the local service. The service assigns a monotonically increasing version
// and stamps every record with its own response time.
type Record struct {
	ID           string    `json:"id"`
	TrackID      string    `json:"trackId"`
	TrackVersion int64     `json:"trackVersion"`
	Command      string    `json:"command"`
	Source       string    `json:"source"`
	Verdict      string    `json:"verdict"`
	Reason       string    `json:"reason,omitempty"`
	ClientTime   time.Time `json:"clientTime"`
	ServerTime   time.Time `json:"serverTime"`
	Version      int64     `json:"version"`
	DedupKey     string    `json:"dedupKey,omitempty"`
}

// Decision is the request body the browser sends when a media-session
// command needs arbitration.
type Decision struct {
	ID           string    `json:"id"`
	TrackID      string    `json:"trackId"`
	TrackVersion int64     `json:"trackVersion"`
	Command      string    `json:"command"`
	Source       string    `json:"source"`
	Verdict      string    `json:"verdict"`
	Reason       string    `json:"reason,omitempty"`
	ClientTime   time.Time `json:"clientTime"`
	DedupKey     string    `json:"dedupKey,omitempty"`
}

// Response wraps the stored record and explicitly reports the service
// version and the time the service produced the response.
type Response struct {
	Record       Record    `json:"record"`
	ServiceName  string    `json:"service"`
	ResponseTime time.Time `json:"responseTime"`
}

// ListResponse is returned by the history endpoint.
type ListResponse struct {
	ServiceName  string    `json:"service"`
	ResponseTime time.Time `json:"responseTime"`
	Latest       int64     `json:"latest"`
	Records      []Record  `json:"records"`
}
