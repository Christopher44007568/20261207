package document

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"sort"
	"strings"
	"time"
)

var (
	ErrChapterNotFound   = errors.New("chapter not found")
	ErrParagraphNotFound = errors.New("paragraph not found")
	ErrDuplicateID       = errors.New("duplicate paragraph id")
	ErrEmptyText         = errors.New("paragraph text is empty")
	ErrUnknownOp         = errors.New("unknown document operation")
)

type Chapter struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Order int    `json:"order"`
}

type Paragraph struct {
	ID          string `json:"id"`
	ChapterID   string `json:"chapterId"`
	Order       int    `json:"order"`
	Text        string `json:"text"`
	Fingerprint string `json:"fingerprint"`
}

type Document struct {
	ID         string      `json:"id"`
	Title      string      `json:"title"`
	Revision   int         `json:"revision"`
	UpdatedAt  time.Time   `json:"updatedAt,omitempty"`
	Chapters   []Chapter   `json:"chapters"`
	Paragraphs []Paragraph `json:"paragraphs"`
}

type Op struct {
	Type             string `json:"type"`
	ParagraphID      string `json:"paragraphId,omitempty"`
	AfterParagraphID string `json:"afterParagraphId,omitempty"`
	ChapterID        string `json:"chapterId,omitempty"`
	TargetChapterID  string `json:"targetChapterId,omitempty"`
	Index            int    `json:"index,omitempty"`
	Text             string `json:"text,omitempty"`
	NewID            string `json:"newId,omitempty"`
}

type Candidate struct {
	ParagraphID string `json:"paragraphId"`
	ChapterID   string `json:"chapterId"`
	Preview     string `json:"preview"`
}

type RemapItem struct {
	Kind        string      `json:"kind"`
	LegacyID    string      `json:"legacyId,omitempty"`
	ParagraphID string      `json:"paragraphId,omitempty"`
	FromID      string      `json:"fromId,omitempty"`
	ToID        string      `json:"toId,omitempty"`
	Status      string      `json:"status,omitempty"`
	Reason      string      `json:"reason,omitempty"`
	Preview     string      `json:"preview,omitempty"`
	Candidates  []Candidate `json:"candidates,omitempty"`
}

type RemapReport struct {
	Kept      int         `json:"kept"`
	Remapped  int         `json:"remapped"`
	Orphaned  int         `json:"orphaned"`
	New       int         `json:"new"`
	Items     []RemapItem `json:"items"`
	Generated time.Time   `json:"generatedAt"`
}

var whitespacePattern = regexp.MustCompile(`\s+`)

func NormalizeText(text string) string {
	text = strings.TrimSpace(text)
	text = whitespacePattern.ReplaceAllString(text, " ")
	return strings.ToLower(text)
}

func Fingerprint(text string) string {
	sum := sha256.Sum256([]byte(NormalizeText(text)))
	return "fp-" + hex.EncodeToString(sum[:])[:16]
}

func Preview(text string, limit int) string {
	text = strings.TrimSpace(whitespacePattern.ReplaceAllString(text, " "))
	runes := []rune(text)
	if limit <= 0 || len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

func (d *Document) Clone() *Document {
	if d == nil {
		return nil
	}
	clone := *d
	clone.Chapters = append([]Chapter(nil), d.Chapters...)
	clone.Paragraphs = append([]Paragraph(nil), d.Paragraphs...)
	return &clone
}

func (d *Document) Chapter(id string) (Chapter, bool) {
	for _, chapter := range d.Chapters {
		if chapter.ID == id {
			return chapter, true
		}
	}
	return Chapter{}, false
}

func (d *Document) Paragraph(id string) (Paragraph, bool) {
	for _, paragraph := range d.Paragraphs {
		if paragraph.ID == id {
			return paragraph, true
		}
	}
	return Paragraph{}, false
}

func (d *Document) Index() map[string]Paragraph {
	result := make(map[string]Paragraph, len(d.Paragraphs))
	for _, paragraph := range d.Paragraphs {
		result[paragraph.ID] = paragraph
	}
	return result
}

func (d *Document) Reorder() {
	sort.SliceStable(d.Chapters, func(i, j int) bool { return d.Chapters[i].Order < d.Chapters[j].Order })
	for index := range d.Paragraphs {
		d.Paragraphs[index].Order = index + 1
	}
}

func (d *Document) ApplyOps(ops []Op, newID func(chapterID string) string) error {
	for _, op := range ops {
		switch op.Type {
		case "insert":
			if strings.TrimSpace(op.Text) == "" {
				return ErrEmptyText
			}
			chapterID := op.ChapterID
			if _, ok := d.Chapter(chapterID); !ok {
				return ErrChapterNotFound
			}
			id := op.NewID
			if id == "" && newID != nil {
				id = newID(chapterID)
			}
			if id == "" {
				return ErrDuplicateID
			}
			if _, exists := d.Paragraph(id); exists {
				return ErrDuplicateID
			}
			paragraph := Paragraph{
				ID:          id,
				ChapterID:   chapterID,
				Text:        op.Text,
				Fingerprint: Fingerprint(op.Text),
			}
			insertAt := len(d.Paragraphs)
			if op.AfterParagraphID != "" {
				if afterIndex := d.paragraphIndex(op.AfterParagraphID); afterIndex >= 0 {
					insertAt = afterIndex + 1
				}
			} else if op.Index > 0 {
				insertAt = op.Index
			}
			if insertAt > len(d.Paragraphs) {
				insertAt = len(d.Paragraphs)
			}
			d.Paragraphs = append(d.Paragraphs, Paragraph{})
			copy(d.Paragraphs[insertAt+1:], d.Paragraphs[insertAt:])
			d.Paragraphs[insertAt] = paragraph
		case "delete":
			index := d.paragraphIndex(op.ParagraphID)
			if index < 0 {
				return ErrParagraphNotFound
			}
			d.Paragraphs = append(d.Paragraphs[:index], d.Paragraphs[index+1:]...)
		case "update":
			index := d.paragraphIndex(op.ParagraphID)
			if index < 0 {
				return ErrParagraphNotFound
			}
			if strings.TrimSpace(op.Text) == "" {
				return ErrEmptyText
			}
			d.Paragraphs[index].Text = op.Text
			d.Paragraphs[index].Fingerprint = Fingerprint(op.Text)
		case "move":
			index := d.paragraphIndex(op.ParagraphID)
			if index < 0 {
				return ErrParagraphNotFound
			}
			targetChapter := op.TargetChapterID
			if targetChapter == "" {
				targetChapter = op.ChapterID
			}
			if _, ok := d.Chapter(targetChapter); !ok {
				return ErrChapterNotFound
			}
			d.Paragraphs[index].ChapterID = targetChapter
		default:
			return ErrUnknownOp
		}
	}
	d.Revision++
	d.UpdatedAt = time.Now()
	d.Reorder()
	return nil
}

func (d *Document) paragraphIndex(id string) int {
	for index := range d.Paragraphs {
		if d.Paragraphs[index].ID == id {
			return index
		}
	}
	return -1
}

func FindFingerprintCandidates(doc *Document, fingerprint string) []Candidate {
	if doc == nil || fingerprint == "" {
		return nil
	}
	var result []Candidate
	for _, paragraph := range doc.Paragraphs {
		if paragraph.Fingerprint == fingerprint {
			result = append(result, Candidate{
				ParagraphID: paragraph.ID,
				ChapterID:   paragraph.ChapterID,
				Preview:     Preview(paragraph.Text, 48),
			})
		}
	}
	return result
}
