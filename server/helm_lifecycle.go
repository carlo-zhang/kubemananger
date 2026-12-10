package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const maxHelmValuesBytes = 1 << 20

type helmReleaseMutation struct {
	Action         string `json:"action"`
	Release        string `json:"release"`
	Namespace      string `json:"namespace"`
	Chart          string `json:"chart"`
	ValuesYAML     string `json:"valuesYaml"`
	Revision       int    `json:"revision"`
	TimeoutSeconds int    `json:"timeoutSeconds"`
	Atomic         bool   `json:"atomic"`
	Wait           bool   `json:"wait"`
	ReuseValues    bool   `json:"reuseValues"`
	ResetValues    bool   `json:"resetValues"`
}

func registerHelmLifecycle(mux *http.ServeMux) {
	mux.HandleFunc("/api/helm-release", helmReleaseLifecycle)
}

func helmReleaseLifecycle(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		helmReleaseRead(w, r)
	case http.MethodPost:
		helmReleaseMutate(w, r)
	default:
		http.Error(w, "method", http.StatusMethodNotAllowed)
	}
}

func helmReleaseRead(w http.ResponseWriter, r *http.Request) {
	release := strings.TrimSpace(r.URL.Query().Get("release"))
	namespace := strings.TrimSpace(r.URL.Query().Get("namespace"))
	action := strings.TrimSpace(r.URL.Query().Get("action"))
	if !valid(release, namespace) {
		respond(w, http.StatusBadRequest, commandResult{Error: "Helm Release 参数无效"})
		return
	}
	if action == "" {
		action = "detail"
	}
	if action != "detail" && action != "status" && action != "values" && action != "all-values" && action != "manifest" && action != "notes" && action != "history" {
		respond(w, http.StatusBadRequest, commandResult{Error: "Helm 查询类型无效"})
		return
	}

	runStatus := func() commandResult {
		return runHelmForRequest(r, 30*time.Second, []string{"status", release, "-n", namespace, "--show-resources", "-o", "json"}, nil)
	}
	runValues := func(all bool) commandResult {
		args := []string{"get", "values", release, "-n", namespace}
		if all {
			args = append(args, "--all")
		}
		args = append(args, "-o", "yaml")
		return runHelmForRequest(r, 30*time.Second, args, nil)
	}
	runManifest := func() commandResult {
		return runHelmForRequest(r, 30*time.Second, []string{"get", "manifest", release, "-n", namespace}, nil)
	}
	runNotes := func() commandResult {
		return runHelmForRequest(r, 30*time.Second, []string{"get", "notes", release, "-n", namespace}, nil)
	}
	runHistory := func() commandResult {
		return runHelmForRequest(r, 30*time.Second, []string{"history", release, "-n", namespace, "-o", "json"}, nil)
	}
	if action != "detail" {
		var result commandResult
		switch action {
		case "status":
			result = runStatus()
		case "values":
			result = runValues(false)
		case "all-values":
			result = runValues(true)
		case "manifest":
			result = runManifest()
		case "notes":
			result = runNotes()
		case "history":
			result = runHistory()
		}
		if !result.OK {
			respond(w, http.StatusBadRequest, result)
			return
		}
		respond(w, http.StatusOK, map[string]any{"ok": true, "action": action, "output": result.Output})
		return
	}

	tasks := []func() commandResult{runStatus, func() commandResult { return runValues(false) }, func() commandResult { return runValues(true) }, runManifest, runNotes, runHistory}
	results := make([]commandResult, len(tasks))
	var wait sync.WaitGroup
	for index, task := range tasks {
		wait.Add(1)
		go func(index int, task func() commandResult) {
			defer wait.Done()
			results[index] = task()
		}(index, task)
	}
	wait.Wait()
	status, values, allValues, manifest, notes, history := results[0], results[1], results[2], results[3], results[4], results[5]
	if !status.OK {
		respond(w, http.StatusBadRequest, status)
		return
	}
	for _, result := range []commandResult{values, allValues, manifest, notes, history} {
		if !result.OK {
			respond(w, http.StatusBadRequest, result)
			return
		}
	}
	var statusJSON, historyJSON any
	if json.Unmarshal([]byte(status.Output), &statusJSON) != nil {
		statusJSON = map[string]any{"raw": status.Output}
	}
	if json.Unmarshal([]byte(history.Output), &historyJSON) != nil {
		historyJSON = []any{}
	}
	respond(w, http.StatusOK, map[string]any{
		"ok":        true,
		"status":    statusJSON,
		"values":    values.Output,
		"allValues": allValues.Output,
		"manifest":  manifest.Output,
		"notes":     notes.Output,
		"history":   historyJSON,
	})
}

func helmReleaseMutate(w http.ResponseWriter, r *http.Request) {
	var request helmReleaseMutation
	decoder := json.NewDecoder(io.LimitReader(r.Body, maxHelmValuesBytes+(64<<10)))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&request) != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: "Helm 操作请求无效"})
		return
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		respond(w, http.StatusBadRequest, commandResult{Error: "Helm 请求只能包含一个 JSON 对象"})
		return
	}
	request.Action = strings.TrimSpace(request.Action)
	request.Release = strings.TrimSpace(request.Release)
	request.Namespace = strings.TrimSpace(request.Namespace)
	request.Chart = strings.TrimSpace(request.Chart)
	if !valid(request.Release, request.Namespace) {
		respond(w, http.StatusBadRequest, commandResult{Error: "Helm Release 参数无效"})
		return
	}
	if len(request.ValuesYAML) > maxHelmValuesBytes {
		respond(w, http.StatusRequestEntityTooLarge, commandResult{Error: "Values YAML 不能超过 1 MiB"})
		return
	}
	timeout := request.TimeoutSeconds
	if timeout == 0 {
		timeout = 120
	}
	if timeout < 15 || timeout > 600 {
		respond(w, http.StatusBadRequest, commandResult{Error: "超时时间必须在 15 到 600 秒之间"})
		return
	}

	var args []string
	var stdin []byte
	switch request.Action {
	case "install", "upgrade", "apply":
		if !valid(request.Chart) {
			respond(w, http.StatusBadRequest, commandResult{Error: "Chart 引用无效"})
			return
		}
		if helmChartUsesRepository(request.Chart) {
			if synced := ensureHelmRepositories(); !synced.OK {
				respond(w, http.StatusBadRequest, synced)
				return
			}
		}
		args = []string{"upgrade", "--install", request.Release, request.Chart, "-n", request.Namespace, "--create-namespace", "--timeout", strconv.Itoa(timeout) + "s", "--history-max", "20"}
		if request.Wait || request.Atomic {
			args = append(args, "--wait")
		}
		if request.Atomic {
			args = append(args, "--atomic")
		}
		if request.ReuseValues {
			args = append(args, "--reuse-values")
		}
		if request.ResetValues {
			args = append(args, "--reset-values")
		}
		if strings.TrimSpace(request.ValuesYAML) != "" {
			args = append(args, "--values", "-")
			stdin = []byte(request.ValuesYAML)
		}
	case "rollback":
		if request.Revision < 1 || request.Revision > 1000000 {
			respond(w, http.StatusBadRequest, commandResult{Error: "Helm Revision 无效"})
			return
		}
		args = []string{"rollback", request.Release, strconv.Itoa(request.Revision), "-n", request.Namespace, "--timeout", strconv.Itoa(timeout) + "s", "--wait"}
		if request.Atomic {
			args = append(args, "--cleanup-on-fail")
		}
	default:
		respond(w, http.StatusBadRequest, commandResult{Error: "Helm 操作类型无效"})
		return
	}

	result := runHelmForRequest(r, time.Duration(timeout+30)*time.Second, args, stdin)
	if !result.OK {
		respond(w, http.StatusBadRequest, result)
		return
	}
	respond(w, http.StatusOK, map[string]any{"ok": true, "output": result.Output})
}
