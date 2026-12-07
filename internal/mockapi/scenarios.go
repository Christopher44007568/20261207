package mockapi

func number(value float64) *float64 {
	return &value
}

func sampled(value float64, unit string) Sample {
	return Sample{Sampled: true, Value: number(value), Unit: unit}
}

func missing(reason string) Sample {
	return Sample{Sampled: false, Value: nil, Reason: reason}
}

func resultForScenario(id string) Result {
	switch id {
	case "jank":
		return Result{
			InputLatency: sampled(112, "ms"),
			LongTask: LongTask{
				Sampled: true, DurationMs: sampled(214, "ms"), StartedAt: 38, Count: 1,
			},
			LayoutShift: LayoutShift{
				Sampled: true, Score: sampled(0.064, ""), OccurredAt: 252,
				Sources: []string{"推荐卡片", "价格标签"},
			},
			Render:  renderTrace(356, 84, 42, 18),
			Effects: Effects{LongTaskMs: 214, LayoutShiftPx: 22},
		}
	case "shift":
		return Result{
			InputLatency: sampled(46, "ms"),
			LongTask: LongTask{
				Sampled: true, DurationMs: sampled(42, "ms"), StartedAt: 18, Count: 0,
			},
			LayoutShift: LayoutShift{
				Sampled: true, Score: sampled(0.286, ""), OccurredAt: 136,
				Sources: []string{"结算摘要", "优惠提示"},
			},
			Render:  renderTrace(184, 32, 58, 24),
			Effects: Effects{LongTaskMs: 0, LayoutShiftPx: 68},
		}
	case "missing":
		return Result{
			InputLatency: missing("PerformanceObserver 未上报 input 样本"),
			LongTask: LongTask{
				Sampled: false, DurationMs: missing("longtask 采样窗口未建立"), Count: 0,
			},
			LayoutShift: LayoutShift{
				Sampled: false, Score: missing("layout-shift 观测器无信号"), OccurredAt: 0,
			},
			Render: RenderTrace{
				Sampled: false, InputToPaintMs: missing("rAF 时间戳缺失"),
				StyleLayoutMs: missing("渲染阶段无样本"), PaintMs: missing("渲染阶段无样本"),
				Phases: []RenderPhase{}, FrameTimestamps: []float64{},
			},
			Effects: Effects{LongTaskMs: 0, LayoutShiftPx: 0},
		}
	case "zero":
		return Result{
			InputLatency: sampled(0, "ms"),
			LongTask: LongTask{
				Sampled: true, DurationMs: sampled(0, "ms"), StartedAt: 0, Count: 0,
			},
			LayoutShift: LayoutShift{
				Sampled: true, Score: sampled(0, ""), OccurredAt: 0,
				Sources: []string{},
			},
			Render:  renderTrace(0, 0, 0, 0),
			Effects: Effects{LongTaskMs: 0, LayoutShiftPx: 0},
		}
	case "late":
		return Result{
			InputLatency: sampled(186, "ms"),
			LongTask: LongTask{
				Sampled: true, DurationMs: sampled(268, "ms"), StartedAt: 64, Count: 1,
			},
			LayoutShift: LayoutShift{
				Sampled: true, Score: sampled(0.118, ""), OccurredAt: 312,
				Sources: []string{"操作状态条"},
			},
			Render:  renderTrace(462, 104, 36, 22),
			Effects: Effects{LongTaskMs: 120, LayoutShiftPx: 18},
		}
	default:
		return Result{
			InputLatency: sampled(34, "ms"),
			LongTask: LongTask{
				Sampled: true, DurationMs: sampled(0, "ms"), StartedAt: 0, Count: 0,
			},
			LayoutShift: LayoutShift{
				Sampled: true, Score: sampled(0.002, ""), OccurredAt: 42,
				Sources: []string{"状态提示"},
			},
			Render:  renderTrace(74, 12, 9, 4),
			Effects: Effects{LongTaskMs: 0, LayoutShiftPx: 0},
		}
	}
}

func renderTrace(total, styleLayout, paint, composite float64) RenderTrace {
	styleStart := 4.0
	layoutStart := styleStart + styleLayout
	paintStart := layoutStart + 12
	compositeStart := paintStart + paint
	return RenderTrace{
		Sampled:        true,
		InputToPaintMs: sampled(total, "ms"),
		StyleLayoutMs:  sampled(styleLayout, "ms"),
		PaintMs:        sampled(paint, "ms"),
		Phases: []RenderPhase{
			{Name: "Style", StartMs: styleStart, DurationMs: styleLayout / 2},
			{Name: "Layout", StartMs: styleStart + styleLayout/2, DurationMs: styleLayout / 2},
			{Name: "Paint", StartMs: paintStart, DurationMs: paint},
			{Name: "Composite", StartMs: compositeStart, DurationMs: composite},
		},
		FrameTimestamps: []float64{18, 34, 50, 68},
	}
}

var scenarios = []Scenario{
	{
		ID: "steady", Name: "平稳交互", Short: "基线", Tone: "calm",
		Description: "采样完整，长任务为真实的 0 ms，用于验证零值与缺失值不会混淆。",
		LatencyMs:   720,
	},
	{
		ID: "jank", Name: "长任务卡顿", Short: "长任务", Tone: "danger",
		Description: "点击后主线程被 214 ms 长任务占用，随后触发推荐位布局偏移。",
		LatencyMs:   1680,
	},
	{
		ID: "shift", Name: "布局抖动", Short: "布局偏移", Tone: "warning",
		Description: "渲染阶段发生明显的 CLS，长任务保持较低，用于区分两类卡顿来源。",
		LatencyMs:   1180,
	},
	{
		ID: "missing", Name: "采样缺失", Short: "未采样", Tone: "missing",
		Description: "观测器未建立或上报，所有指标为 null，绝不折叠成数值 0。",
		LatencyMs:   960,
	},
	{
		ID: "zero", Name: "真实零延迟", Short: "零延迟", Tone: "zero",
		Description: "采样成功且每个阶段都确实为 0，展示 sampled=true、value=0。",
		LatencyMs:   640,
	},
	{
		ID: "late", Name: "迟到结果", Short: "迟到", Tone: "late",
		Description: "响应延迟约 4.8 秒，用于验证新轮次开始前释放旧请求与 RAF 资源。",
		LatencyMs:   4800,
	},
}
