package mockbackend

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"offlinequeue/internal/backend"
	"offlinequeue/internal/domain"
)

// Client calls a standalone Go mock server over HTTP.
type Client struct {
	BaseURL    string
	HTTP       *http.Client
	DefaultCtx time.Duration
}

func NewClient(baseURL string) *Client {
	return &Client{
		BaseURL: strings.TrimRight(baseURL, "/"),
		HTTP:    &http.Client{Timeout: 5 * time.Second},
	}
}

func (c *Client) Apply(ctx context.Context, req backend.Request) (*domain.Receipt, error) {
	body, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/changes/replay", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Idempotency-Key", req.OperationID)

	resp, err := c.HTTP.Do(httpReq)
	if err != nil {
		return nil, &backend.APIError{Code: "http_transport", Message: err.Error(), HTTPStatus: 0, Retryable: true, Timeout: isTimeoutErr(err)}
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))

	if resp.StatusCode >= 400 {
		var envelope struct {
			Error *backend.APIError `json:"error"`
		}
		_ = json.Unmarshal(payload, &envelope)
		if envelope.Error != nil {
			if envelope.Error.HTTPStatus == 0 {
				envelope.Error.HTTPStatus = resp.StatusCode
			}
			return nil, envelope.Error
		}
		return nil, &backend.APIError{Code: "http_error", Message: fmt.Sprintf("mock returned HTTP %d: %s", resp.StatusCode, string(payload)), HTTPStatus: resp.StatusCode, Retryable: resp.StatusCode >= 500}
	}

	var envelope struct {
		Receipt *domain.Receipt `json:"receipt"`
	}
	if err := json.Unmarshal(payload, &envelope); err != nil {
		return nil, fmt.Errorf("decode mock receipt: %w", err)
	}
	if envelope.Receipt == nil {
		return nil, fmt.Errorf("mock response missing receipt")
	}
	return envelope.Receipt, nil
}

func (c *Client) GetRecord(ctx context.Context, recordID string) (*backend.RecordSnapshot, error) {
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, c.BaseURL+"/records/"+recordID, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.HTTP.Do(httpReq)
	if err != nil {
		return nil, &backend.APIError{Code: "http_transport", Message: err.Error(), Retryable: true, Timeout: isTimeoutErr(err)}
	}
	defer resp.Body.Close()
	payload, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode >= 400 {
		var envelope struct {
			Error *backend.APIError `json:"error"`
		}
		_ = json.Unmarshal(payload, &envelope)
		if envelope.Error != nil {
			return nil, envelope.Error
		}
		return nil, &backend.APIError{Code: "http_error", Message: string(payload), HTTPStatus: resp.StatusCode}
	}
	var envelope struct {
		Record *backend.RecordSnapshot `json:"record"`
	}
	if err := json.Unmarshal(payload, &envelope); err != nil {
		return nil, err
	}
	return envelope.Record, nil
}

func isTimeoutErr(err error) bool {
	if err == nil {
		return false
	}
	if ce, ok := err.(interface{ Timeout() bool }); ok && ce.Timeout() {
		return true
	}
	return strings.Contains(err.Error(), "deadline exceeded") || strings.Contains(err.Error(), "Client.Timeout exceeded")
}
