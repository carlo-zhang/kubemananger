package main

import (
	"bytes"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWebBundles(t *testing.T) {
	root := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", `<!-- bundle js -->
<script src="a.js?v=96"></script>
<script src="b.js"></script>
<!-- endbundle -->
<script src="single.js"></script>`)
	write("a.js", "first() // comment")
	write("b.js", "(second)()"+strings.Repeat(" ", 1100))
	assets, err := packWeb(root)
	if err != nil {
		t.Fatal(err)
	}
	var path string
	for name, asset := range assets {
		if bundleName.MatchString(name) {
			path = "/" + name
			if !bytes.Contains(asset.data, []byte("first() // comment\n;\n/* b.js */\n(second)()")) {
				t.Fatal("script boundary or order lost")
			}
		}
	}
	if path == "" || !strings.Contains(string(assets["index.html"].data), path[1:]+`"></script>
<script src="single.js">`) {
		t.Fatal("incorrect index order")
	}
	handler := webHandler(root)
	for _, q := range []string{"0.00", "0.5"} {
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Accept-Encoding", "gzip;q="+q)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if (w.Header().Get("Content-Encoding") == "gzip") != (q == "0.5") || w.Header().Get("Vary") != "Accept-Encoding" || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
			t.Fatal(w.Header())
		}
		req.Header.Set("If-None-Match", w.Header().Get("ETag"))
		w = httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != 304 || w.Body.Len() != 0 || w.Header().Get("Vary") != "Accept-Encoding" {
			t.Fatal(w.Result())
		}
	}
	write("a.js", "changed()")
	updated, err := packWeb(root)
	if err != nil || updated[path[1:]].data != nil {
		t.Fatal("changed script reused old URL")
	}
	w := httptest.NewRecorder()
	webHandler(root).ServeHTTP(w, httptest.NewRequest("GET", path, nil))
	if w.Code != 404 {
		t.Fatal("missing bundle returned HTML")
	}
}

func TestWebEntryPoint(t *testing.T) {
	assets, err := packWeb("../dist")
	if err != nil {
		t.Fatal(err)
	}
	index := string(assets["index.html"].data)
	if len(assets) < 3 || strings.Contains(index, "<!-- bundle") || !strings.Contains(index, "vendor/xterm/xterm.js") {
		t.Fatal("check bundle groups")
	}
	t.Logf("script and stylesheet requests: %d", strings.Count(index, "<script src=")+strings.Count(index, `rel="stylesheet"`))
}
