package diff

// MaxEqualContext is the number of equal rows kept between two change
// groups before they are split into separate hunks.
const MaxEqualContext = 3

// GroupHunks assigns stable hunk IDs to rows. Each maximal run of changed
// rows (with at most MaxEqualContext equal rows inside) becomes one hunk.
// The hunk's Source describes where the imported data originated and its
// Handled flag starts false so callers can track unhandled items.
func GroupHunks(rows []Row, source Source) ([]Row, []Hunk) {
	hunks := make([]Hunk, 0)
	hunkIdx := 0

	// First pass: mark hunk boundaries.
	hunkIDAt := make([]string, len(rows))
	currentID := ""
	gap := 0
	for idx, row := range rows {
		if row.Op == OpEqual {
			if currentID != "" {
				gap++
				if gap > MaxEqualContext {
					currentID = ""
					gap = 0
				}
			}
			hunkIDAt[idx] = currentID
			continue
		}
		if currentID == "" {
			currentID = hunkID(hunkIdx)
			hunkIdx++
			hunks = append(hunks, Hunk{
				ID:       currentID,
				Source:   source,
				Handled:  false,
				RowStart: idx,
			})
		}
		gap = 0
		hunkIDAt[idx] = currentID
	}

	// Second pass: attach IDs and close hunk ranges/counts.
	for idx := range rows {
		id := hunkIDAt[idx]
		if id == "" {
			continue
		}
		rows[idx].HunkID = id
		for h := range hunks {
			if hunks[h].ID != id {
				continue
			}
			hunks[h].RowEnd = idx
			switch rows[idx].Op {
			case OpAdd:
				hunks[h].AddCount++
			case OpDel:
				hunks[h].DelCount++
			}
		}
	}

	return rows, hunks
}

// UnhandledHunks returns hunk IDs whose Handled flag is false. The diff
// list surfaces these as the outstanding review queue.
func UnhandledHunks(hunks []Hunk) []string {
	out := make([]string, 0, len(hunks))
	for _, h := range hunks {
		if !h.Handled {
			out = append(out, h.ID)
		}
	}
	return out
}

func hunkID(index int) string {
	return "h" + itoa(index)
}
