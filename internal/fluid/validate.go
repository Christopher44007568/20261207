package fluid

import (
	"math"
	"strconv"
	"strings"
)

// Validate enforces legal scale intervals, role ordering and the 200% text
// zoom readability/overflow rules. It returns a ValidationError listing
// every problem so the UI can surface all blocking reasons at once.
func Validate(cfg Config) error {
	var violations []Violation
	add := func(code, path, message string) {
		violations = append(violations, Violation{Code: code, Path: path, Message: message})
	}
	checkNum := func(path string, v float64) bool {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			add("ILLEGAL_SCALE", path, "value must be a finite number")
			return false
		}
		return true
	}
	checkRange := func(path string, v, lo, hi float64) {
		if !checkNum(path, v) {
			return
		}
		if v < lo || v > hi {
			add("ILLEGAL_SCALE", path, "value outside allowed interval")
		}
	}

	if strings.TrimSpace(cfg.ExperimentID) == "" {
		add("ILLEGAL_ID", "experimentId", "experiment id is required")
	}
	checkRange("vpMinRem", cfg.VPMinRem, minVPRem, maxVPRem)
	checkRange("vpMaxRem", cfg.VPMaxRem, minVPRem, maxVPRem)
	checkRange("maxContentRem", cfg.MaxContentRem, minContentRem, maxContentRem)
	if checkNum("vpMinRem", cfg.VPMinRem) && checkNum("vpMaxRem", cfg.VPMaxRem) &&
		cfg.VPMinRem >= cfg.VPMaxRem {
		add("ILLEGAL_INTERVAL", "vpMaxRem", "vpMaxRem must be greater than vpMinRem")
	}

	checkScale := func(role Role, s Scale) {
		p := string(role)
		checkRange(p+".minRem", s.MinRem, minScaleRem, maxScaleRem)
		checkRange(p+".maxRem", s.MaxRem, minScaleRem, maxScaleRem)
		if checkNum(p+".minRem", s.MinRem) && checkNum(p+".maxRem", s.MaxRem) &&
			s.MinRem > s.MaxRem {
			add("ILLEGAL_INTERVAL", p+".maxRem", "maxRem must be greater than or equal to minRem")
		}
	}
	checkScale(RoleHeading, cfg.Heading)
	checkScale(RoleBody, cfg.Body)
	checkScale(RoleCaption, cfg.Caption)

	// Typographic order: heading >= body >= caption at both ends.
	if cfg.Heading.MinRem < cfg.Body.MinRem || cfg.Body.MinRem < cfg.Caption.MinRem {
		add("RATIO_ORDER", "minRem", "min sizes must follow heading >= body >= caption")
	}
	if cfg.Heading.MaxRem < cfg.Body.MaxRem || cfg.Body.MaxRem < cfg.Caption.MaxRem {
		add("RATIO_ORDER", "maxRem", "max sizes must follow heading >= body >= caption")
	}

	// Only run zoom checks when the raw dimensions are themselves finite.
	if len(violations) == 0 {
		for _, z := range EvaluateZoom(cfg) {
			rolePath := string(z.Role)
			if z.Overflow {
				add("ZOOM_OVERFLOW", rolePath,
					"200% zoom overflows the measure at viewport "+formatVP(z.VPRem))
			}
			if z.LineTooLong {
				add("ZOOM_LINE_WIDTH", rolePath,
					"200% zoom line too long at viewport "+formatVP(z.VPRem))
			}
			if z.LineTooShort {
				add("ZOOM_LINE_WIDTH", rolePath,
					"200% zoom line too short at viewport "+formatVP(z.VPRem))
			}
		}
	}

	if len(violations) > 0 {
		return &ValidationError{Violations: violations}
	}
	return nil
}

func formatVP(vp float64) string {
	return strings.TrimRight(strings.TrimRight(formatFloat(vp), "0"), ".") + "rem"
}

func formatFloat(v float64) string {
	return strconv.FormatFloat(v, 'f', 2, 64)
}
