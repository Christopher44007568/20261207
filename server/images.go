package server

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
)

// generatePNG 生成一张确定性的渐变图，便于本地离线测试且每次像素稳定。
// 不依赖任何第三方编解码库，全部使用标准库 image/png。
func generatePNG(width, height, seed int) ([]byte, error) {
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{
				R: uint8((x + seed) % 256),
				G: uint8((y + seed*2) % 256),
				B: uint8((x + y + seed*3) % 256),
				A: 255,
			})
		}
	}

	var buf bytes.Buffer
	encoder := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := encoder.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
