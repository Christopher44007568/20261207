package api

import "accessiblelist/internal/sample"

type QueryEcho struct {
	Sort      string   `json:"sort"`
	Direction string   `json:"direction"`
	Filter    string   `json:"filter"`
	Search    string   `json:"search"`
	Selected  []string `json:"selected"`
	Focus     string   `json:"focus"`
	Cancelled bool     `json:"cancelled"`
}

type GroupBoundary struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Start int    `json:"start"`
	End   int    `json:"end"`
	Count int    `json:"count"`
}

type Focus struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Index    int    `json:"index"`
	Position int    `json:"position"`
	Total    int    `json:"total"`
	Label    string `json:"label"`
}

type Announcement struct {
	Summary    string          `json:"summary"`
	ResultText string          `json:"resultText"`
	SelectText string          `json:"selectionText"`
	GroupText  string          `json:"groupText"`
	Groups     []GroupBoundary `json:"groups"`
}

type Response struct {
	Stage         string          `json:"stage"`
	SampleToken   string          `json:"sampleToken"`
	Query         QueryEcho       `json:"query"`
	Results       []sample.Item   `json:"results"`
	ResultCount   int             `json:"resultCount"`
	SelectedCount int             `json:"selectedCount"`
	Groups        []GroupBoundary `json:"groupBoundaries"`
	Focus         *Focus          `json:"focus"`
	Announcement  Announcement    `json:"announcement"`
	ResponseTime  float64         `json:"responseTimeMs"`
}
