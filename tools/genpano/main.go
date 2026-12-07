// Command genpano renders a default equirectangular panorama PNG so the
// viewer can load an image entirely from local disk.
package main

import (
	"flag"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
)

func main() {
	out := flag.String("out", "web/assets/pano.png", "output path")
	flag.Parse()

	const w, h = 2048, 1024
	img := image.NewNRGBA(image.Rect(0, 0, w, h))

	for y := 0; y < h; y++ {
		// Vertical gradient: sky at top, ground at bottom.
		t := float64(y) / float64(h-1)
		for x := 0; x < w; x++ {
			u := float64(x) / float64(w)
			var r, g, b uint8
			switch {
			case t < 0.5: // sky: deep blue -> light
				k := t / 0.5
				r = uint8(30 + 90*k)
				g = uint8(60 + 120*k)
				b = uint8(140 + 100*k)
			default: // ground: warm tones
				k := (t - 0.5) / 0.5
				r = uint8(120 + 60*k)
				g = uint8(90 + 30*k)
				b = uint8(60 + 20*k)
			}
			// Grid lines every 15 degrees to make rotation visible.
			if math.Mod(u*24, 1) < 0.004 || math.Mod(t*12, 1) < 0.008 {
				r, g, b = 240, 240, 240
			}
			img.SetNRGBA(x, y, color.NRGBA{r, g, b, 255})
		}
	}

	// Colored direction bands so yaw changes are obvious.
	bands := []color.NRGBA{
		{220, 60, 60, 255},  // north-ish
		{60, 200, 90, 255},  // east-ish
		{240, 200, 60, 255}, // south-ish
		{70, 120, 240, 255}, // west-ish
	}
	for i, c := range bands {
		x0 := i * w / 4
		for x := x0; x < x0+w/16; x++ {
			for y := h*3/8; y < h*5/8; y++ {
				img.SetNRGBA(x%w, y, c)
			}
		}
	}

	f, err := os.Create(*out)
	if err != nil {
		panic(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		panic(err)
	}
}
