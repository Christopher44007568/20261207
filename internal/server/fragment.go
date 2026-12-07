package server

import (
	"html/template"
	"net/http"

	"dsdswitch/internal/content"
)

const fragmentTemplateName = "fragment.html"

var fragmentTemplate = template.Must(
	template.ParseFS(templateFS, "templates/"+fragmentTemplateName),
)

func renderDeclarative(w http.ResponseWriter, payloadJSON string, identity content.Identity) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-Content-Mode", "declarative")
	w.Header().Set("X-Request-Id", identity.RequestID)
	w.Header().Set("X-User-Id", identity.UserID)
	w.Header().Set("X-Session-Id", identity.SessionID)
	status := http.StatusOK
	w.WriteHeader(status)
	_ = fragmentTemplate.ExecuteTemplate(w, fragmentTemplateName, map[string]any{
		"PayloadJSON": template.JS(payloadJSON),
		"Identity":    identity,
	})
}
