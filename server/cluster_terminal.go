package main

import (
	"crypto/sha1"
	"encoding/base64"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

type terminalCommandAudit struct {
	buffer   []byte
	escaping bool
	lastCR   bool
}

func (audit *terminalCommandAudit) consume(payload []byte, emit func(string)) {
	for _, character := range payload {
		if audit.escaping {
			if (character >= 'A' && character <= 'Z') || (character >= 'a' && character <= 'z') || character == '~' {
				audit.escaping = false
			}
			continue
		}
		switch character {
		case 0x1b:
			audit.escaping = true
		case '\r', '\n':
			if character == '\n' && audit.lastCR {
				audit.lastCR = false
				continue
			}
			audit.lastCR = character == '\r'
			command := strings.TrimSpace(string(audit.buffer))
			audit.buffer = audit.buffer[:0]
			if command != "" {
				emit(redactTerminalCommand(command))
			}
		case 0x7f, 0x08:
			audit.lastCR = false
			if len(audit.buffer) > 0 {
				_, size := utf8.DecodeLastRune(audit.buffer)
				audit.buffer = audit.buffer[:len(audit.buffer)-size]
			}
		case 0x03, 0x04, 0x15:
			audit.lastCR = false
			audit.buffer = audit.buffer[:0]
		default:
			audit.lastCR = false
			if character >= 0x20 && len(audit.buffer) < 2048 {
				audit.buffer = append(audit.buffer, character)
			}
		}
	}
}

func redactTerminalCommand(command string) string {
	command = strings.Join(strings.Fields(command), " ")
	if command == "" {
		return ""
	}
	lower := strings.ToLower(command)
	sensitive := []string{"password", "passwd", "token", "secret", "authorization:", "private-key", "client-secret", "sshpass", "--password", "bearer "}
	for _, marker := range sensitive {
		if strings.Contains(lower, marker) {
			name := strings.Fields(command)[0]
			return name + " [敏感参数已隐藏]"
		}
	}
	if len(command) > 512 {
		return command[:512]
	}
	return command
}

// clusterTerminal exposes an administrator-only interactive shell in the
// kubemanager container. KUBECONFIG is pinned to the selected managed cluster,
// so kubectl and helm commands operate on the same cluster as the UI header.
func clusterTerminal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet || !requireRoleLevel(w, r, 3) {
		if r.Method != http.MethodGet {
			http.Error(w, "method", http.StatusMethodNotAllowed)
		}
		return
	}
	if !webSocketSameOrigin(r) {
		http.Error(w, "cluster shell origin rejected", http.StatusForbidden)
		return
	}
	key := r.Header.Get("Sec-WebSocket-Key")
	decodedKey, keyErr := base64.StdEncoding.DecodeString(key)
	if !headerHasToken(r.Header.Get("Connection"), "upgrade") ||
		!equalFoldHeader(r.Header.Get("Upgrade"), "websocket") ||
		r.Header.Get("Sec-WebSocket-Version") != "13" || keyErr != nil || len(decodedKey) != 16 {
		http.Error(w, "invalid cluster shell request", http.StatusBadRequest)
		return
	}
	columns := terminalDimension(r.URL.Query().Get("cols"), 120, 20, 500)
	rows := terminalDimension(r.URL.Query().Get("rows"), 36, 5, 300)
	path, err := kubeconfigForCluster(clusterIDFromRequest(r))
	if err != nil {
		respond(w, http.StatusBadRequest, commandResult{Error: err.Error()})
		return
	}
	master, slave, err := openLinuxPTY(rows, columns)
	if err != nil {
		http.Error(w, "interactive cluster shell unavailable: "+err.Error(), http.StatusInternalServerError)
		return
	}
	defer master.Close()
	defer slave.Close()
	hijacker, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "websocket unsupported", http.StatusInternalServerError)
		return
	}
	conn, rw, err := hijacker.Hijack()
	if err != nil {
		return
	}
	defer conn.Close()
	acceptHash := sha1.Sum([]byte(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	accept := base64.StdEncoding.EncodeToString(acceptHash[:])
	if _, err = fmt.Fprintf(rw, "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n", accept); err != nil {
		return
	}
	if err = rw.Flush(); err != nil {
		return
	}

	stopped := make(chan struct{})
	var stopOnce sync.Once
	stop := func() { stopOnce.Do(func() { close(stopped) }) }
	var wsMu sync.Mutex
	wsOutput := &terminalWebSocketWriter{conn: conn, mu: &wsMu, onFail: stop}
	clusterID := clusterIDFromRequest(r)
	cmd := commandWithKubeconfig(r.Context(), path, "/bin/sh", "-i")
	cmd.Env = append(cmd.Env,
		"HOME=/tmp",
		"KUBEMANAGER_CLUSTER="+clusterID,
		"PS1=kubemanager["+clusterID+"]:\\w$ ",
	)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = slave, slave, slave
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true, Ctty: 0}
	cmd.WaitDelay = 5 * time.Second
	if err = cmd.Start(); err != nil {
		wsMu.Lock()
		_ = writeWSFrameWithDeadline(conn, 0x1, []byte("cluster shell start failed: "+err.Error()), time.Second)
		_ = writeWSFrameWithDeadline(conn, 0x8, []byte{0x03, 0xf3}, time.Second)
		wsMu.Unlock()
		return
	}
	shellAuditStarted := time.Now()
	recordAuditEvent(r, "cluster.shell.open", "", "Cluster", clusterID, http.StatusSwitchingProtocols, 0, "shell=/bin/sh")
	defer func() {
		recordAuditEvent(r, "cluster.shell.close", "", "Cluster", clusterID, http.StatusOK, int(time.Since(shellAuditStarted).Milliseconds()), "shell=/bin/sh")
	}()
	_ = slave.Close()

	processDone := make(chan struct{})
	go func() { _ = cmd.Wait(); close(processDone); stop() }()
	input := make(chan []byte, 16)
	outputDone := make(chan struct{})
	var ioWG sync.WaitGroup
	ioWG.Add(3)
	go func() {
		defer ioWG.Done()
		defer close(outputDone)
		buffer := make([]byte, 4096)
		for {
			n, readErr := master.Read(buffer)
			if n > 0 {
				if _, writeErr := wsOutput.Write(buffer[:n]); writeErr != nil {
					stop()
					return
				}
			}
			if readErr != nil {
				stop()
				return
			}
		}
	}()
	go func() {
		defer ioWG.Done()
		defer close(input)
		for {
			opcode, payload, readErr := readWS(rw.Reader)
			if readErr != nil {
				stop()
				return
			}
			switch opcode {
			case 0x1, 0x2:
				select {
				case input <- payload:
				default:
					stop()
					return
				}
			case 0x8:
				wsMu.Lock()
				_ = writeWSFrameWithDeadline(conn, 0x8, payload, time.Second)
				wsMu.Unlock()
				stop()
				return
			case 0x9:
				wsMu.Lock()
				pongErr := writeWSFrameWithDeadline(conn, 0xa, payload, 5*time.Second)
				wsMu.Unlock()
				if pongErr != nil {
					stop()
					return
				}
			}
		}
	}()
	go func() {
		defer ioWG.Done()
		commandAudit := &terminalCommandAudit{}
		recordCommands := currentAuditSettings().ShellCommandAudit
		for payload := range input {
			if len(payload) > 0 {
				if recordCommands {
					commandAudit.consume(payload, func(command string) {
						recordAuditEvent(r, "cluster.shell.command", "", "Cluster", clusterID, http.StatusOK, 0, "command="+command)
					})
				}
				if _, writeErr := master.Write(payload); writeErr != nil {
					stop()
					return
				}
			}
		}
	}()

	<-stopped
	processExited := false
	select {
	case <-processDone:
		processExited = true
		select {
		case <-outputDone:
		case <-time.After(100 * time.Millisecond):
		}
	case <-time.After(200 * time.Millisecond):
	}
	if !processExited && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	if !processExited {
		select {
		case <-processDone:
		case <-time.After(5 * time.Second):
		}
	}
	wsMu.Lock()
	_ = writeWSFrameWithDeadline(conn, 0x8, []byte{0x03, 0xe8}, time.Second)
	wsMu.Unlock()
	_ = conn.Close()
	_ = master.Close()
	ioWG.Wait()
}

func equalFoldHeader(value, expected string) bool {
	return len(value) == len(expected) && (value == expected || headerHasToken(value, expected))
}
