package queue

import (
	"fmt"
	"sort"

	"offlinequeue/internal/domain"
)

// Plan is the deterministic scheduling view of a queue snapshot.
type Plan struct {
	Order   []string          `json:"order"`
	Stale   map[string]string `json:"stale,omitempty"`
	Blocked map[string]string `json:"blocked,omitempty"`
}

type graph struct {
	nodes    map[string]*domain.Operation
	edges    map[string]map[string]struct{}
	inDegree map[string]int
}

func newGraph(st *domain.State) *graph {
	g := &graph{
		nodes:    make(map[string]*domain.Operation, len(st.Operations)),
		edges:    make(map[string]map[string]struct{}),
		inDegree: make(map[string]int),
	}
	for _, op := range st.Operations {
		g.nodes[op.ID] = op
		g.edges[op.ID] = make(map[string]struct{})
	}
	return g
}

func (g *graph) addEdge(from, to string) {
	if from == "" || to == "" || from == to {
		return
	}
	if _, ok := g.nodes[from]; !ok {
		return
	}
	if _, ok := g.nodes[to]; !ok {
		return
	}
	if _, exists := g.edges[from][to]; exists {
		return
	}
	g.edges[from][to] = struct{}{}
	g.inDegree[to]++
}

// BuildPlan constructs explicit dependencies plus same-record lifecycle
// edges inside one branch, then returns a stable topological order.
func BuildPlan(st *domain.State) (*Plan, error) {
	g := newGraph(st)

	for _, op := range st.Operations {
		for _, depID := range op.Dependencies {
			g.addEdge(depID, op.ID)
		}
	}

	type chainKey struct{ group, record string }
	chains := make(map[chainKey][]*domain.Operation)
	for _, op := range st.Operations {
		key := chainKey{group: op.GroupID, record: op.RecordID}
		chains[key] = append(chains[key], op)
	}
	for _, ops := range chains {
		sort.SliceStable(ops, func(i, j int) bool {
			if ops[i].Sequence != ops[j].Sequence {
				return ops[i].Sequence < ops[j].Sequence
			}
			return ops[i].ID < ops[j].ID
		})
		for i := 1; i < len(ops); i++ {
			g.addEdge(ops[i-1].ID, ops[i].ID)
		}
	}

	ready := make([]string, 0)
	for id := range g.nodes {
		if g.inDegree[id] == 0 {
			ready = append(ready, id)
		}
	}

	order := make([]string, 0, len(g.nodes))
	for len(ready) > 0 {
		sort.SliceStable(ready, func(i, j int) bool {
			return scheduleKey(g.nodes[ready[i]]) < scheduleKey(g.nodes[ready[j]])
		})
		next := ready[0]
		ready = ready[1:]
		order = append(order, next)

		neighbors := make([]string, 0, len(g.edges[next]))
		for to := range g.edges[next] {
			neighbors = append(neighbors, to)
		}
		sort.Strings(neighbors)
		for _, to := range neighbors {
			g.inDegree[to]--
			if g.inDegree[to] == 0 {
				ready = append(ready, to)
			}
		}
	}

	if len(order) != len(g.nodes) {
		return nil, fmt.Errorf("dependency cycle detected in queue")
	}

	return &Plan{
		Order:   order,
		Stale:   DetectStaleAfterDelete(st),
		Blocked: DetectBlocked(st, g),
	}, nil
}

func scheduleKey(op *domain.Operation) string {
	kindRank := int64(2)
	switch op.Kind {
	case domain.KindDelete:
		kindRank = 0
	case domain.KindCreate:
		kindRank = 1
	case domain.KindUpdate:
		kindRank = 2
	}
	return fmt.Sprintf("%02d-%020d-%s", kindRank, op.Sequence, op.ID)
}

// DetectStaleAfterDelete marks trailing updates that can never apply after a
// confirmed delete. The delete is therefore replayed before those edits and
// the invalid edits are retained as audit/state rather than sent to server.
func DetectStaleAfterDelete(st *domain.State) map[string]string {
	out := make(map[string]string)
	byRecord := make(map[string][]*domain.Operation)
	for _, op := range st.Operations {
		byRecord[op.RecordID] = append(byRecord[op.RecordID], op)
	}
	for recordID, ops := range byRecord {
		sort.SliceStable(ops, func(i, j int) bool {
			if ops[i].Sequence != ops[j].Sequence {
				return ops[i].Sequence < ops[j].Sequence
			}
			return ops[i].ID < ops[j].ID
		})
		var confirmedDelete *domain.Operation
		for _, op := range ops {
			if op.Kind == domain.KindDelete && op.Status == domain.StatusSucceeded {
				confirmedDelete = op
			}
			if confirmedDelete == nil || op.Kind != domain.KindUpdate {
				continue
			}
			if op.Status == domain.StatusQueued || op.Status == domain.StatusFailed {
				out[op.ID] = fmt.Sprintf("删除操作 %s 已确认删除记录 %s，其后编辑 %s 已失效",
					confirmedDelete.ID, recordID, op.ID)
			}
		}
	}
	return out
}

// DetectBlocked finds live operations whose dependency was discarded or
// marked blocked. Paused operations are left under explicit user control.
func DetectBlocked(st *domain.State, g *graph) map[string]string {
	out := make(map[string]string)
	for _, op := range st.Operations {
		if op.Status != domain.StatusQueued && op.Status != domain.StatusFailed {
			continue
		}
		for depID := range g.edgesReverse(op.ID) {
			dep := g.nodes[depID]
			if dep == nil {
				continue
			}
			switch dep.Status {
			case domain.StatusDiscarded:
				out[op.ID] = fmt.Sprintf("依赖操作 %s 已放弃", depID)
			case domain.StatusBlocked:
				out[op.ID] = fmt.Sprintf("依赖操作 %s 被阻塞", depID)
			case domain.StatusStale:
				out[op.ID] = fmt.Sprintf("依赖操作 %s 已失效", depID)
			}
		}
	}
	return out
}

func (g *graph) edgesReverse(to string) map[string]struct{} {
	out := make(map[string]struct{})
	for from, edges := range g.edges {
		if _, ok := edges[to]; ok {
			out[from] = struct{}{}
		}
	}
	return out
}

// WouldCreateCycle reports whether adding edge depID -> newID would cycle.
func WouldCreateCycle(st *domain.State, newID, depID string) bool {
	if newID == depID {
		return true
	}
	adj := make(map[string][]string)
	for _, op := range st.Operations {
		for _, dep := range op.Dependencies {
			adj[dep] = append(adj[dep], op.ID)
		}
	}
	adj[depID] = append(adj[depID], newID)
	seen := make(map[string]bool)
	stack := []string{newID}
	for len(stack) > 0 {
		cur := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		if cur == depID {
			return true
		}
		if seen[cur] {
			continue
		}
		seen[cur] = true
		stack = append(stack, adj[cur]...)
	}
	return false
}
