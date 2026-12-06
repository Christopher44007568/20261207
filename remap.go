package main

import "strings"

// flatIndex 将 (段落, 段内偏移) 转换为以 "\n" 连接后的扁平下标。
func flatIndex(paragraphs []string, para, offset int) int {
	idx := 0
	for i := 0; i < para && i < len(paragraphs); i++ {
		idx += len([]rune(paragraphs[i])) + 1
	}
	return idx + offset
}

// locateFlat 将扁平下标转换回 (段落, 段内偏移)。
func locateFlat(paragraphs []string, flat int) (int, int) {
	idx := 0
	for i, p := range paragraphs {
		w := len([]rune(p)) + 1
		if flat < idx+w {
			return i, flat - idx
		}
		idx += w
	}
	last := len(paragraphs) - 1
	if last < 0 {
		return 0, 0
	}
	return last, len([]rune(paragraphs[last]))
}

func joinParas(paragraphs []string) string { return strings.Join(paragraphs, "\n") }

// findAll 返回 sub 在 text 中所有出现位置的扁平起始下标（按 rune 计）。
func findAll(text, sub string) []int {
	if sub == "" {
		return nil
	}
	tr, sr := []rune(text), []rune(sub)
	var out []int
	for i := 0; i+len(sr) <= len(tr); i++ {
		if string(tr[i:i+len(sr)]) == sub {
			out = append(out, i)
		}
	}
	return out
}

// rangeFromAnchor 依据起止锚点与上下文在当前段落中定位范围。
func rangeFromAnchor(paragraphs []string, a Anchor) (TextRange, bool) {
	// 首选：原始坐标仍与锚点文本吻合。
	if a.StartPara < len(paragraphs) && a.EndPara < len(paragraphs) {
		sp := []rune(paragraphs[a.StartPara])
		ep := []rune(paragraphs[a.EndPara])
		if a.StartOffset+len([]rune(a.StartQuote)) <= len(sp) &&
			string(sp[a.StartOffset:a.StartOffset+len([]rune(a.StartQuote))]) == a.StartQuote &&
			a.EndOffset-len([]rune(a.EndQuote)) >= 0 &&
			a.EndOffset <= len(ep) &&
			string(ep[a.EndOffset-len([]rune(a.EndQuote)):a.EndOffset]) == a.EndQuote {
			return TextRange{a.StartPara, a.StartOffset, a.EndPara, a.EndOffset}, true
		}
	}
	// 次选：用 前缀+起点引文 与 终点引文+后缀 重新搜索。
	text := joinParas(paragraphs)
	starts := findAll(text, a.StartPrefix+a.StartQuote)
	ends := findAll(text, a.EndQuote+a.EndSuffix)
	if len(starts) > 0 && len(ends) > 0 {
		sFlat := starts[0] + len([]rune(a.StartPrefix))
		eFlat := ends[0] + len([]rune(a.EndQuote))
		if sFlat <= eFlat {
			sp, so := locateFlat(paragraphs, sFlat)
			ep, eo := locateFlat(paragraphs, eFlat)
			return TextRange{sp, so, ep, eo}, true
		}
	}
	return TextRange{}, false
}

// rangesForText 在新版本段落中查找完整选中文本，返回范围列表。
func rangesForText(paragraphs []string, selected string) []TextRange {
	text := joinParas(paragraphs)
	var ranges []TextRange
	for _, s := range findAll(text, selected) {
		sp, so := locateFlat(paragraphs, s)
		ep, eo := locateFlat(paragraphs, s+len([]rune(selected)))
		ranges = append(ranges, TextRange{sp, so, ep, eo})
	}
	return ranges
}

// rangesForFragments 逐段查找选中文本的段落片段（用于拆分检测）。
func rangesForFragments(paragraphs []string, fragments []string) []TextRange {
	var ranges []TextRange
	for _, f := range fragments {
		if f == "" {
			continue
		}
		if rs := rangesForText(paragraphs, f); len(rs) > 0 {
			ranges = append(ranges, rs[0])
		}
	}
	return ranges
}
