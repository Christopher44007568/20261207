package manager

import (
	"sync"
	"testing"

	"slotfallback/internal/simulator"
)

func TestConcurrentProcessingAndSnapshots(t *testing.T) {
	m := New([]string{"header", "footer"})
	var wg sync.WaitGroup

	for worker := 0; worker < 8; worker++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				entry := sampleEntry(
					"w-entry",
					"header",
					simulator.KindUpsert,
					"content",
					simulator.SourceFeed,
					int64(id*100+i),
				)
				entry.EntryID = "entry"
				m.Process(entry)
				_ = m.Snapshot()
			}
		}(worker)
	}
	wg.Wait()

	snap := m.Snapshot()
	if snap.Revision == 0 {
		t.Fatal("no revisions recorded")
	}
	if len(snap.Views) != 2 || snap.Views[0].Revision != snap.Views[1].Revision {
		t.Fatal("views diverged under concurrency")
	}
}
