package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"

	"cachepreview/internal/cachepreview"
	"cachepreview/internal/httpapi"
)

func seedStore(store *cachepreview.Store) {
	records := []cachepreview.IndexRecord{
		{ID: "doc-1", Kind: cachepreview.KindDocument, SizeBytes: 4_800_000, OfflineFeature: "离线阅读：项目方案.docx"},
		{ID: "doc-2", Kind: cachepreview.KindDocument, SizeBytes: 2_200_000, OfflineFeature: "离线阅读：季度预算.xlsx"},
		{ID: "doc-shared", Kind: cachepreview.KindDocument, SizeBytes: 1_500_000,
			SharedWith: []string{"reader-a", "reader-b"}, OfflineFeature: "离线阅读：共享手册.pdf"},
		{ID: "doc-inuse", Kind: cachepreview.KindDocument, SizeBytes: 900_000,
			UsedBy: []string{"offline-reader"}, OfflineFeature: "离线阅读：编辑中的合同.docx"},
		{
			ID: "team-manual", Kind: cachepreview.KindDocument, SizeBytes: 1_250_000,
			SharedWith:     []string{"reader-a", "reader-b"},
			OfflineFeature: "离线阅读：团队共享手册（双副本）",
			Copies: []cachepreview.CopyRecord{
				{ID: "team-manual-used-copy", SizeBytes: 800_000, UsedBy: []string{"reader-a"}},
				{ID: "team-manual-free-copy", SizeBytes: 450_000},
			},
		},
		{ID: "thumb-1", Kind: cachepreview.KindThumbnail, SizeBytes: 120_000, OfflineFeature: "离线相册缩略图"},
		{ID: "thumb-2", Kind: cachepreview.KindThumbnail, SizeBytes: 98_000, OfflineFeature: "离线文档列表缩略图"},
		{ID: "thumb-shared", Kind: cachepreview.KindThumbnail, SizeBytes: 64_000,
			SharedWith: []string{"gallery", "doc-list"}, OfflineFeature: "离线相册缩略图"},
		{ID: "log-1", Kind: cachepreview.KindLog, SizeBytes: 512_000, OfflineFeature: "离线诊断日志"},
		{ID: "log-2", Kind: cachepreview.KindLog, SizeBytes: 300_000, OfflineFeature: "离线同步日志"},
		{ID: "draft-1", Kind: cachepreview.KindDraft, SizeBytes: 76_000, OfflineFeature: "离线邮件草稿"},
		{ID: "draft-2", Kind: cachepreview.KindDraft, SizeBytes: 43_000, OfflineFeature: "离线表单草稿"},
	}
	for _, record := range records {
		store.Upsert(record)
	}
}

func main() {
	addr := flag.String("addr", ":8080", "HTTP listen address")
	webDir := flag.String("web", "web", "static web assets directory")
	failOn := flag.String("inject-fail-on", "", "entry or copy id whose deletion fails (rollback demo)")
	flag.Parse()

	store := cachepreview.NewStore()
	seedStore(store)
	if *failOn != "" {
		target := *failOn
		store.SetDeleteHook(func(id string) error {
			if id == target {
				return &injectedError{id: target}
			}
			return nil
		})
	}

	server := &http.Server{
		Addr:              *addr,
		Handler:           httpapi.NewServer(cachepreview.NewManager(store), *webDir).Mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("cache preview service listening on %s (web: %s)", *addr, *webDir)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	}()

	<-ctx.Done()
	log.Printf("shutting down cache preview service")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		log.Printf("graceful shutdown failed: %v", err)
	}
}

type injectedError struct{ id string }

func (e *injectedError) Error() string {
	return "injected deletion failure on " + e.id
}
