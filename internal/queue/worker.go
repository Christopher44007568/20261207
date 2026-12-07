package queue

import (
	"context"
	"time"
)

// StartWorker runs queued work after wake notifications or a fixed tick.
// Failed operations are not automatically retried by the background loop;
// explicit replay/retry requests opt into failed items.
func (e *Engine) StartWorker(ctx context.Context, interval time.Duration) {
	if interval <= 0 {
		interval = time.Second
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-e.wake:
			_, _ = e.Run(ctx, ReplayOptions{RetryFailed: false})
		case <-ticker.C:
			_, _ = e.Run(ctx, ReplayOptions{RetryFailed: false})
		}
	}
}
