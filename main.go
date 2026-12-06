package main

import (
	"flag"
	"log"
	"net/http"
	"time"
)

// 请求来源记录中间件：记录方法、路径、客户端标识与场景。
func sourceLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		clientID := r.Header.Get("X-Client-Id")
		if clientID == "" {
			clientID = "anonymous"
		}
		next.ServeHTTP(w, r)
		log.Printf("[req] src=%s scenario=%s %s %s (%s)",
			clientID, CurrentScenario(), r.Method, r.URL.Path, time.Since(start).Round(time.Millisecond))
	})
}

func main() {
	addr := flag.String("addr", ":8090", "listen address")
	flag.Parse()
	mux := http.NewServeMux()
	registerAPI(mux)
	mux.Handle("/", http.FileServer(http.Dir("web")))

	log.Printf("选区范围批注模块 本地联调服务启动: http://localhost%s", *addr)
	log.Fatal(http.ListenAndServe(*addr, sourceLogger(mux)))
}
