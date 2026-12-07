package sample

// Item is the deterministic record returned by the accessibility stage stub.
type Item struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Status   string `json:"status"`
	Group    string `json:"group"`
	Updated  string `json:"updated"`
	Selected bool   `json:"selected"`
	Rank     int    `json:"rank"`
}

// Items is the stable sample set. Rank is the original, user-controlled order.
func Items() []Item {
	return []Item{
		{ID: "a11y-01", Title: "Accessible charts", Status: "available", Group: "A", Updated: "2026-11-28", Selected: true, Rank: 1},
		{ID: "a11y-02", Title: "Keyboard navigation", Status: "available", Group: "A", Updated: "2026-11-30", Selected: false, Rank: 2},
		{ID: "a11y-03", Title: "Screen reader notes", Status: "review", Group: "A", Updated: "2026-12-01", Selected: true, Rank: 3},
		{ID: "a11y-04", Title: "Focus restoration", Status: "available", Group: "B", Updated: "2026-12-02", Selected: false, Rank: 4},
		{ID: "a11y-05", Title: "Live region queue", Status: "review", Group: "B", Updated: "2026-12-03", Selected: true, Rank: 5},
		{ID: "a11y-06", Title: "Reduced motion", Status: "available", Group: "B", Updated: "2026-11-26", Selected: false, Rank: 6},
		{ID: "a11y-07", Title: "Contrast audit", Status: "review", Group: "C", Updated: "2026-12-04", Selected: false, Rank: 7},
		{ID: "a11y-08", Title: "Voice control labels", Status: "available", Group: "C", Updated: "2026-12-05", Selected: true, Rank: 8},
		{ID: "a11y-09", Title: "Group boundaries", Status: "available", Group: "C", Updated: "2026-12-06", Selected: false, Rank: 9},
		{ID: "a11y-10", Title: "Background refresh", Status: "archived", Group: "D", Updated: "2026-11-20", Selected: false, Rank: 10},
		{ID: "a11y-11", Title: "Selection count", Status: "archived", Group: "D", Updated: "2026-11-21", Selected: true, Rank: 11},
		{ID: "a11y-12", Title: "Stale summary guard", Status: "available", Group: "D", Updated: "2026-12-06", Selected: false, Rank: 12},
	}
}
