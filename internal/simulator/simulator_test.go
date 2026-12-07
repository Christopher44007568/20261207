package simulator

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestSamplesAreNotRepeated(t *testing.T) {
	sim := New()
	start, err := sim.StartSession("drag")
	if err != nil {
		t.Fatalf("start session: %v", err)
	}

	seen := make(map[int]bool)
	var previousJSON string
	for i := 1; i <= 12; i++ {
		resp, err := sim.NextSample(start.SessionID)
		if err != nil {
			t.Fatalf("sample %d: %v", i, err)
		}
		if resp.Status != "sampling" {
			t.Fatalf("sample %d status = %q, want sampling", i, resp.Status)
		}
		if resp.Seq != i {
			t.Fatalf("seq = %d, want %d (必须严格递增、不重复返回同一响应)", resp.Seq, i)
		}
		if resp.Frame == nil || resp.Frame.Seq != i {
			t.Fatalf("frame payload missing or mismatched at %d", i)
		}
		if seen[resp.Seq] {
			t.Fatalf("duplicate seq %d", resp.Seq)
		}
		seen[resp.Seq] = true

		raw, _ := json.Marshal(resp.Frame)
		if string(raw) == previousJSON {
			t.Fatalf("第 %d 帧与上一帧完全相同，模拟器重复返回了同一测试响应", i)
		}
		previousJSON = string(raw)
	}
}

func TestMissingPhaseIsNilNotZero(t *testing.T) {
	sim := New()
	start, _ := sim.StartSession("scroll")
	// seq=7 时应出现一个缺失阶段：先取前 6 帧，再取第 7 帧。
	for i := 0; i < 6; i++ {
		if _, err := sim.NextSample(start.SessionID); err != nil {
			t.Fatal(err)
		}
	}
	resp, err := sim.NextSample(start.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	var missing, zeros int
	for _, phase := range resp.Frame.Phases {
		if phase.Cost == nil {
			missing++
			continue
		}
		if *phase.Cost == 0 {
			zeros++
		}
	}
	if missing != 1 {
		t.Fatalf("缺失阶段数 = %d, want 1", missing)
	}
	if zeros != 0 {
		t.Fatalf("缺失样本被写成了 0 耗时，数量 = %d", zeros)
	}
}

func TestOverBudgetFramesAppear(t *testing.T) {
	sim := New()
	start, _ := sim.StartSession("overlay")
	var overBudget int
	for i := 1; i <= 10; i++ {
		resp, err := sim.NextSample(start.SessionID)
		if err != nil {
			t.Fatal(err)
		}
		var total float64
		for _, phase := range resp.Frame.Phases {
			if phase.Cost != nil {
				total += *phase.Cost
			}
		}
		if total > resp.Frame.BudgetMs {
			overBudget++
		}
	}
	if overBudget == 0 {
		t.Fatal("没有产生任何超预算帧，无法演示超预算场景")
	}
}

func TestEndSessionStopsSampling(t *testing.T) {
	sim := New()
	start, _ := sim.StartSession("drag")
	if _, err := sim.NextSample(start.SessionID); err != nil {
		t.Fatal(err)
	}
	if err := sim.EndSession(start.SessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := sim.NextSample(start.SessionID); !errors.Is(err, ErrUnknownSession) {
		t.Fatalf("结束会话后采样 err = %v, want ErrUnknownSession", err)
	}
	if err := sim.EndSession(start.SessionID); !errors.Is(err, ErrUnknownSession) {
		t.Fatalf("重复结束 err = %v, want ErrUnknownSession", err)
	}
	if sim.ActiveSessions() != 0 {
		t.Fatalf("残留会话数 = %d, want 0", sim.ActiveSessions())
	}
}

func TestBadScenarioRejected(t *testing.T) {
	sim := New()
	if _, err := sim.StartSession("pinch"); !errors.Is(err, ErrBadScenario) {
		t.Fatalf("err = %v, want ErrBadScenario", err)
	}
}

func TestConcurrentStartAndSample(t *testing.T) {
	sim := New()
	const workers = 32
	var wg sync.WaitGroup
	errCh := make(chan error, workers*4)
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			start, err := sim.StartSession("scroll")
			if err != nil {
				errCh <- err
				return
			}
			for k := 0; k < 20; k++ {
				resp, err := sim.NextSample(start.SessionID)
				if err != nil {
					errCh <- err
					return
				}
				// 成功路径必须携带完整帧；失败绝不能伪装成完整结果。
				if resp.Status != "sampling" || resp.Frame == nil {
					errCh <- errors.New("成功响应缺少完整帧数据")
					return
				}
			}
			if err := sim.EndSession(start.SessionID); err != nil {
				errCh <- err
			}
		}()
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
	if sim.ActiveSessions() != 0 {
		t.Fatalf("并发收尾后残留会话 = %d", sim.ActiveSessions())
	}
}

func TestHTTPStatusesAndFlushFailure(t *testing.T) {
	srv := httptest.NewServer(New().Handler(""))
	defer srv.Close()

	resp, err := http.Post(srv.URL+"/api/session?scenario=drag", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("start status = %d", resp.StatusCode)
	}
	var start StartResponse
	if err := json.NewDecoder(resp.Body).Decode(&start); err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()

	sample, err := http.Get(srv.URL + "/api/sample/" + start.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	if sample.StatusCode != http.StatusOK {
		t.Fatalf("sample status = %d", sample.StatusCode)
	}
	sample.Body.Close()

	flush, err := http.Get(srv.URL + "/api/flush/" + start.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	defer flush.Body.Close()
	if flush.StatusCode != http.StatusConflict {
		t.Fatalf("flush status = %d, want 409", flush.StatusCode)
	}
	var failure apiError
	if err := json.NewDecoder(flush.Body).Decode(&failure); err != nil {
		t.Fatal(err)
	}
	if failure.Status != "error" || !strings.Contains(failure.Reason, "temporary handle") {
		t.Fatalf("失败响应被伪装: %+v", failure)
	}

	endReq, _ := http.NewRequest(http.MethodDelete, srv.URL+"/api/session/"+start.SessionID, nil)
	end, err := http.DefaultClient.Do(endReq)
	if err != nil {
		t.Fatal(err)
	}
	end.Body.Close()
	if end.StatusCode != http.StatusOK {
		t.Fatalf("end status = %d", end.StatusCode)
	}

	gone, err := http.Get(srv.URL + "/api/sample/" + start.SessionID)
	if err != nil {
		t.Fatal(err)
	}
	gone.Body.Close()
	if gone.StatusCode != http.StatusNotFound {
		t.Fatalf("post-end sample status = %d, want 404", gone.StatusCode)
	}
}
