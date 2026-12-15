package main

import (
	"bytes"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

var (
	bundleName  = regexp.MustCompile(`^bundle-[0-9a-f]{40}\.(js|css)$`)
	bundleBlock = regexp.MustCompile(`(?s)<!-- bundle (js|css) -->(.*?)<!-- endbundle -->`)
	bundleTags  = map[string]*regexp.Regexp{
		"css": regexp.MustCompile(`^<link rel="stylesheet" href="([a-zA-Z0-9_.-]+\.css)(?:\?v=[0-9]+)?" />$`),
		"js":  regexp.MustCompile(`^<script src="([a-zA-Z0-9_.-]+\.js)(?:\?v=[0-9]+)?"></script>$`),
	}
)

type webAsset struct {
	data []byte
	etag string
}

// Only explicitly marked groups of same-directory styles and independent
// scripts may be combined. Standalone globals and vendor files keep their order.
func packWeb(root string) (map[string]webAsset, error) {
	index, err := os.ReadFile(filepath.Join(root, "index.html"))
	if err != nil {
		return nil, err
	}
	assets := make(map[string]webAsset)
	var html bytes.Buffer
	last := 0
	for _, m := range bundleBlock.FindAllSubmatchIndex(index, -1) {
		html.Write(index[last:m[0]])
		last = m[1]
		ext := string(index[m[2]:m[3]])
		var body bytes.Buffer
		for _, line := range strings.Split(strings.TrimSpace(string(index[m[4]:m[5]])), "\n") {
			tag := bundleTags[ext].FindStringSubmatch(strings.TrimSpace(line))
			if tag == nil {
				return nil, fmt.Errorf("unexpected %s bundle entry %q", ext, line)
			}
			data, err := os.ReadFile(filepath.Join(root, tag[1]))
			if err != nil {
				return nil, err
			}
			fmt.Fprintf(&body, "/* %s */\n", tag[1])
			body.Write(data)
			body.WriteByte('\n')
			if ext == "js" {
				body.WriteString(";\n")
			}
		}
		etag := staticETag(body.Bytes())
		name := "bundle-" + strings.Trim(etag, `"`) + "." + ext
		assets[name] = webAsset{body.Bytes(), etag}
		if ext == "js" {
			fmt.Fprintf(&html, `<script src="%s"></script>`, name)
		} else {
			fmt.Fprintf(&html, `<link rel="stylesheet" href="%s" />`, name)
		}
	}
	html.Write(index[last:])
	assets["index.html"] = webAsset{html.Bytes(), staticETag(html.Bytes())}
	return assets, nil
}

func webHandler(root string) http.Handler {
	assets, err := packWeb(root)
	if err != nil {
		log.Printf("serving original web files: %v", err)
		return http.HandlerFunc(static)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p == "" {
			p = "index.html"
		}
		if asset, ok := assets[p]; ok {
			serveAsset(w, r, p, asset.data, asset.etag)
			return
		}
		if bundleName.MatchString(p) {
			http.NotFound(w, r)
			return
		}
		static(w, r)
	})
}
