package main

import (
	"reflect"
	"testing"
)

func TestTerminalCommandAuditCapturesCompleteLines(t *testing.T) {
	parser := &terminalCommandAudit{}
	commands := []string{}
	emit := func(command string) { commands = append(commands, command) }
	parser.consume([]byte("kubectl get po"), emit)
	parser.consume([]byte("ds\r"), emit)
	parser.consume([]byte("jq --versiom\bn\n"), emit)
	want := []string{"kubectl get pods", "jq --version"}
	if !reflect.DeepEqual(commands, want) {
		t.Fatalf("commands=%q want=%q", commands, want)
	}
}

func TestTerminalCommandAuditRedactsSensitiveArguments(t *testing.T) {
	for _, command := range []string{
		"curl -H 'Authorization: Bearer abc' https://example.com",
		"kubectl create secret generic api --from-literal=token=abc",
		"export PASSWORD=hunter2",
	} {
		redacted := redactTerminalCommand(command)
		if redacted == command || redacted == "" {
			t.Fatalf("sensitive command was not redacted: %q", redacted)
		}
	}
	if got := redactTerminalCommand("kubectl get pods -A"); got != "kubectl get pods -A" {
		t.Fatalf("safe command changed: %q", got)
	}
}
