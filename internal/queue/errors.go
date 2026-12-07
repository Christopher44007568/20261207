package queue

import "fmt"

// Error is an HTTP-mappable queue domain error.
type Error struct {
	Code       string `json:"code"`
	Message    string `json:"message"`
	HTTPStatus int    `json:"httpStatus"`
}

func (e *Error) Error() string {
	if e == nil {
		return "queue error"
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

func NewError(code, message string, status int) *Error {
	return &Error{Code: code, Message: message, HTTPStatus: status}
}

var (
	ErrInvalidInput = func(msg string) *Error { return NewError("invalid_request", msg, 400) }
	ErrNotFound     = func(msg string) *Error { return NewError("not_found", msg, 404) }
	ErrConflict     = func(msg string) *Error { return NewError("conflict", msg, 409) }
)
