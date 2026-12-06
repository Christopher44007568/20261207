package main

import (
	"errors"
	"time"
)

// remapAll 将新版本应用到全部批注：检测拆分、合并、删除并更新状态。
// 已确认(confirmed)的决定不被后续变更推翻，仅追加历史。
func (s *Store) remapAll(clientID string, v DocVersion) {
	for _, anno := range s.annotations {
		if len(anno.Ranges) == 0 && anno.Status == StatusPending && anno.CopiedFrom != "" {
			continue // 复制产生、尚未圈选范围的批注不参与映射
		}
		prevCount := len(anno.Ranges)
		var next []TextRange
		var status, reason string

		switch {
		case anno.Status == StatusInvalid && anno.Reason == ReasonContentDeleted:
			// 恢复旧版本等场景：尝试用完整选中文本重新映射。
			if rs := rangesForText(v.Paragraphs, anno.Text); len(rs) > 0 {
				next, status = rs, StatusActive
			} else if rs := rangesForFragments(v.Paragraphs, anno.Fragments); len(rs) > 0 {
				next, status, reason = rs, StatusPending, ReasonRangeSplit
			} else {
				continue // 仍无法定位，保留原失效原因
			}
		default:
			if rs := rangesForText(v.Paragraphs, anno.Text); len(rs) == 1 {
				next, status = rs, StatusActive
				if prevCount > 1 {
					status, reason = StatusPending, ReasonRangeMerged
				}
			} else if rs := rangesForFragments(v.Paragraphs, anno.Fragments); len(rs) > 0 {
				next, status, reason = rs, StatusPending, ReasonRangeSplit
			} else {
				next, status, reason = nil, StatusInvalid, ReasonContentDeleted
			}
		}

		if anno.Confirmed {
			// 已确认决定不被推翻：范围照常重映射，状态保持。
			anno.Ranges = next
			anno.VersionID = v.ID
			anno.History = append(anno.History, HistoryEntry{
				At: time.Now(), VersionID: v.ID, Action: "remap",
				Detail: "已确认决定保持不变，仅重映射范围",
			})
			continue
		}
		if status != anno.Status || reason != anno.Reason || len(next) != prevCount {
			anno.History = append(anno.History, HistoryEntry{
				At: time.Now(), VersionID: v.ID, Action: "remap", Reason: reason,
				Detail: status,
			})
		}
		anno.Ranges, anno.Status, anno.Reason, anno.VersionID = next, status, reason, v.ID
	}
}

// ApplyVersion 提交新文档版本（含并发检查），并对全部批注重映射。
func (s *Store) ApplyVersion(clientID string, paragraphs []string, baseVersion int) (DocVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.currentVersion()
	if baseVersion != cur.ID {
		s.logOp(clientID, "apply_version", baseVersion, "", "", false, ErrStaleBase.Error(), "旧响应转入历史")
		return DocVersion{}, ErrStaleBase
	}
	v := DocVersion{
		ID:         cur.ID + 1,
		Paragraphs: paragraphs,
		CreatedAt:  time.Now(),
		Source:     clientID,
	}
	s.versions = append(s.versions, v)
	s.remapAll(clientID, v)
	s.logOp(clientID, "apply_version", v.ID, "", "", true, "", "")
	return v, nil
}

// RestoreVersion 恢复旧版本：以其内容生成新版本并重新映射批注。
func (s *Store) RestoreVersion(clientID string, versionID, baseVersion int) (DocVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	cur := s.currentVersion()
	if baseVersion != cur.ID {
		s.logOp(clientID, "restore_version", baseVersion, "", "", false, ErrStaleBase.Error(), "旧响应转入历史")
		return DocVersion{}, ErrStaleBase
	}
	var old *DocVersion
	for i := range s.versions {
		if s.versions[i].ID == versionID {
			old = &s.versions[i]
			break
		}
	}
	if old == nil {
		s.logOp(clientID, "restore_version", baseVersion, "", "", false, "version not found", "")
		return DocVersion{}, errors.New("version not found")
	}
	paras := make([]string, len(old.Paragraphs))
	copy(paras, old.Paragraphs)
	v := DocVersion{
		ID:         cur.ID + 1,
		Paragraphs: paras,
		CreatedAt:  time.Now(),
		Source:     clientID + " (restore v" + itoa(versionID) + ")",
	}
	s.versions = append(s.versions, v)
	s.remapAll(clientID, v)
	s.logOp(clientID, "restore_version", v.ID, "", "", true, "", "restored_from="+itoa(versionID))
	return v, nil
}

// ConfirmAnnotation 用户确认待确认批注：决定进入历史，后续变更不得推翻。
func (s *Store) ConfirmAnnotation(clientID, id string, accept bool, baseVersion int) (*Annotation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	anno, ok := s.annotations[id]
	if !ok {
		s.logOp(clientID, "confirm", baseVersion, id, "", false, "annotation not found", "")
		return nil, errors.New("annotation not found")
	}
	cur := s.currentVersion()
	if baseVersion != cur.ID {
		// 并发冲突：旧响应转入历史，不改变当前状态。
		anno.History = append(anno.History, HistoryEntry{
			At: time.Now(), VersionID: baseVersion, Action: "stale_response",
			Reason: ReasonStaleResponse, Detail: "基于 v" + itoa(baseVersion) + " 的响应已过期",
		})
		s.logOp(clientID, "confirm", baseVersion, id, "", false, ErrStaleBase.Error(), "旧响应转入历史")
		return nil, ErrStaleBase
	}
	anno.Confirmed = true
	if accept {
		anno.Status, anno.Reason = StatusActive, ""
	} else {
		anno.Status, anno.Reason = StatusInvalid, "rejected_by_user"
	}
	anno.History = append(anno.History, HistoryEntry{
		At: time.Now(), VersionID: cur.ID, Action: "confirm",
		Detail: map[bool]string{true: "accept", false: "reject"}[accept],
	})
	s.logOp(clientID, "confirm", cur.ID, id, "", true, "", anno.Status)
	return anno, nil
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
