package api

import (
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"accessiblelist/internal/sample"
)

type queryOptions struct {
	Echo        QueryEcho
	Filter      string
	HasSelected bool
	Selected    map[string]bool
	Delay       time.Duration
}

func parseQuery(values url.Values) (queryOptions, error) {
	var options queryOptions
	options.Echo.Sort = strings.ToLower(strings.TrimSpace(values.Get("sort")))
	if options.Echo.Sort == "" {
		options.Echo.Sort = "manual"
	}
	options.Echo.Direction = strings.ToLower(strings.TrimSpace(values.Get("direction")))
	if options.Echo.Direction == "" {
		options.Echo.Direction = "asc"
	}
	options.Echo.Filter = strings.ToLower(strings.TrimSpace(values.Get("filter")))
	if options.Echo.Filter == "" {
		options.Echo.Filter = "all"
	}
	options.Filter = options.Echo.Filter
	options.Echo.Search = strings.TrimSpace(values.Get("search"))
	options.Echo.Focus = strings.TrimSpace(values.Get("focus"))
	if len(options.Echo.Search) > 200 || len(options.Echo.Focus) > 80 {
		return options, fmt.Errorf("search or focus value is too long")
	}

	options.HasSelected = values.Has("selected")
	options.Selected = make(map[string]bool)
	for _, raw := range strings.Split(values.Get("selected"), ",") {
		id := strings.TrimSpace(raw)
		if id != "" {
			options.Selected[id] = true
		}
	}
	options.Echo.Selected = stableIDs(options.Selected)

	cancelled, err := parseBool(values.Get("cancel"))
	if err != nil {
		return options, err
	}
	options.Echo.Cancelled = cancelled
	if cancelled {
		options.Echo.Sort = "manual"
		options.Echo.Direction = "asc"
	}

	switch options.Echo.Sort {
	case "manual", "title", "status", "updated":
	default:
		return options, fmt.Errorf("unsupported sort %q", options.Echo.Sort)
	}
	switch options.Echo.Direction {
	case "asc", "desc":
	default:
		return options, fmt.Errorf("unsupported direction %q", options.Echo.Direction)
	}
	switch options.Filter {
	case "all", "available", "review", "archived", "selected":
	default:
		return options, fmt.Errorf("unsupported filter %q", options.Filter)
	}

	delayMS := 0
	if raw := values.Get("delay_ms"); raw != "" {
		delayMS, err = strconv.Atoi(raw)
		if err != nil || delayMS < 0 || delayMS > 2000 {
			return options, fmt.Errorf("delay_ms must be between 0 and 2000")
		}
	}
	options.Delay = time.Duration(delayMS) * time.Millisecond
	return options, nil
}

func parseBool(raw string) (bool, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "0", "false", "no":
		return false, nil
	case "1", "true", "yes":
		return true, nil
	default:
		return false, fmt.Errorf("invalid boolean value %q", raw)
	}
}

func stableIDs(set map[string]bool) []string {
	ids := make([]string, 0, len(set))
	for _, item := range sample.Items() {
		if set[item.ID] {
			ids = append(ids, item.ID)
		}
	}
	return ids
}

func methodAllowed(r *http.Request) bool {
	return r.Method == http.MethodGet || r.Method == http.MethodHead
}
