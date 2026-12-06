package fluid

import "math"

// FluidRem returns the fluid font size (rem) for a role at viewport width
// vpRem, using a linear interpolation clamped to the role's min/max pair.
// It is the headless twin of the browser's clamp() expression.
func FluidRem(s Scale, vpRem, vpMin, vpMax float64) float64 {
	if vpRem <= vpMin {
		return s.MinRem
	}
	if vpRem >= vpMax {
		return s.MaxRem
	}
	span := vpMax - vpMin
	if span <= 0 {
		return s.MinRem
	}
	t := (vpRem - vpMin) / span
	return s.MinRem + t*(s.MaxRem-s.MinRem)
}

// ContentRem is the available measure width at a viewport, capped by the
// experiment's max content measure and reduced by page padding.
func ContentRem(vpRem, maxContentRem float64) float64 {
	measure := vpRem - maxLinePadding
	if measure > maxContentRem {
		measure = maxContentRem
	}
	if measure < 0 {
		return 0
	}
	return measure
}

// CPL estimates characters per line for font size fsRem on a measure of
// contentRem, using the Latin average advance.
func CPL(contentRem, fsRem float64) float64 {
	if fsRem <= 0 {
		return 0
	}
	return contentRem / (fsRem * latinAdvance)
}

// widestTokenRem estimates the width of the longest unbreakable token when
// rendered at fsRem. CJK runs are treated as unbreakable up to cjkTokenChars.
func widestTokenRem(fsRem float64) float64 {
	latin := float64(longLatinToken) * fsRem * latinAdvance
	cjk := float64(cjkTokenChars) * fsRem * cjkAdvance
	return math.Max(latin, cjk)
}

// ZoomCheck captures one 200% text-zoom measurement at a viewport extreme.
type ZoomCheck struct {
	VPRem        float64 `json:"vpRem"`
	Role         Role    `json:"role"`
	FontRem      float64 `json:"fontRem"`
	ContentRem   float64 `json:"contentRem"`
	CPL          float64 `json:"cpl"`
	CPLMin       float64 `json:"cplMin"`
	CPLMax       float64 `json:"cplMax"`
	TokenRem     float64 `json:"tokenRem"`
	Overflow     bool    `json:"overflow"`
	LineTooLong  bool    `json:"lineTooLong"`
	LineTooShort bool    `json:"lineTooShort"`
}

// EvaluateZoom runs the 200% text-zoom checks for every role at both
// viewport extremes (and the midpoint), returning every measurement.
func EvaluateZoom(cfg Config) []ZoomCheck {
	viewports := []float64{cfg.VPMinRem, (cfg.VPMinRem + cfg.VPMaxRem) / 2, cfg.VPMaxRem}
	roles := []Role{RoleHeading, RoleBody, RoleCaption}
	scales := map[Role]Scale{RoleHeading: cfg.Heading, RoleBody: cfg.Body, RoleCaption: cfg.Caption}
	out := make([]ZoomCheck, 0, len(viewports)*len(roles))
	for _, vp := range viewports {
		content := ContentRem(vp, cfg.MaxContentRem)
		for _, role := range roles {
			base := FluidRem(scales[role], vp, cfg.VPMinRem, cfg.VPMaxRem)
			fs := base * minZoomScale
			cpl := CPL(content, fs)
			bounds := roleCPL[role]
			token := widestTokenRem(fs)
			out = append(out, ZoomCheck{
				VPRem:        vp,
				Role:         role,
				FontRem:      round2(fs),
				ContentRem:   round2(content),
				CPL:          round2(cpl),
				CPLMin:       bounds.min,
				CPLMax:       bounds.max,
				TokenRem:     round2(token),
				Overflow:     token > content,
				LineTooLong:  cpl > bounds.max,
				LineTooShort: cpl < bounds.min,
			})
		}
	}
	return out
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}
