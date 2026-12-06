package fluid

// DefaultConfig returns the factory configuration for an experiment.
// It passes every 200% zoom check and is what "reset to default" restores.
func DefaultConfig(experimentID string) Config {
	return Config{
		ExperimentID:  experimentID,
		VPMinRem:      22.5, // 360px
		VPMaxRem:      90,   // 1440px
		MaxContentRem: 45,   // 720px measure
		Heading:       Scale{MinRem: 1.6, MaxRem: 2.5},
		Body:          Scale{MinRem: 1, MaxRem: 1.375},
		Caption:       Scale{MinRem: 0.875, MaxRem: 1},
	}
}

// Defaults is the experiment-independent baseline used to verify that a
// reset only clears the targeted experiment.
func Defaults() Config {
	return DefaultConfig("")
}
