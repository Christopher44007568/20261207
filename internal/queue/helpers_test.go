package queue_test

import (
	"testing"
	"time"

	"offlinequeue/internal/domain"
	"offlinequeue/internal/mockbackend"
	"offlinequeue/internal/queue"
	"offlinequeue/internal/store"
)

type testEnv struct {
	t     *testing.T
	dir   string
	store *store.Store
	mock  *mockbackend.Server
	eng   *queue.Engine
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	dir := t.TempDir()
	dataStore, err := store.New(dir)
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	mock := mockbackend.New()
	eng, err := queue.New(dataStore, mock,
		queue.WithCallTimeout(2*time.Second),
		queue.WithTransientRetries(1),
	)
	if err != nil {
		t.Fatalf("queue.New: %v", err)
	}
	return &testEnv{t: t, dir: dir, store: dataStore, mock: mock, eng: eng}
}

func (e *testEnv) add(in queue.AddOperationInput) *domain.Operation {
	e.t.Helper()
	op, created, err := e.eng.AddOperation(in)
	if err != nil {
		e.t.Fatalf("AddOperation(%s): %v", in.ID, err)
	}
	if !created {
		e.t.Fatalf("AddOperation(%s) unexpectedly returned existing operation", in.ID)
	}
	return op
}

type operationView struct {
	ID             string
	Status         string
	Attempts       int
	BaseVersion    int64
	LastErrorCode  string
	CurrentVersion int64
	ReceiptVersion int64
	Duplicate      bool
}

func (e *testEnv) operation(id string) *operationView {
	e.t.Helper()
	st := e.eng.Snapshot()
	for _, op := range st.Operations {
		if op.ID == id {
			v := &operationView{
				ID: op.ID, Status: string(op.Status), Attempts: op.Attempts, BaseVersion: op.BaseVersion,
			}
			if op.LastError != nil {
				v.LastErrorCode = op.LastError.Code
				v.CurrentVersion = op.LastError.CurrentVersion
			}
			if op.Receipt != nil {
				v.ReceiptVersion = op.Receipt.Version
				v.Duplicate = op.Receipt.Duplicate
			}
			return v
		}
	}
	e.t.Fatalf("operation %s not found", id)
	return nil
}

func (e *testEnv) restart() *queue.Engine {
	e.t.Helper()
	dataStore, err := store.New(e.dir)
	if err != nil {
		e.t.Fatal(err)
	}
	eng, err := queue.New(dataStore, e.mock,
		queue.WithCallTimeout(2*time.Second),
		queue.WithTransientRetries(1),
	)
	if err != nil {
		e.t.Fatal(err)
	}
	e.store = dataStore
	e.eng = eng
	return eng
}
