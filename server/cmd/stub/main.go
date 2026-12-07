package main

import (
	"flag"
	"log"
	"net/http"

	stubapp "imagestub"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "本地接口桩监听地址")
	flag.Parse()

	stub := stubapp.New()
	log.Printf("浏览器图像解码任务台接口桩已启动：http://%s", *addr)
	log.Print("外网访问已被阻断，仅允许回环地址")

	if err := http.ListenAndServe(*addr, stub.Handler()); err != nil {
		log.Fatal(err)
	}
}
