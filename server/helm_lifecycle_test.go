package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHelmLifecycleRejectsInvalidRead(t *testing.T) {
	request := httptest.NewRequest(http.MethodGet, "/api/helm-release?action=detail", nil)
	recorder := httptest.NewRecorder()
	helmReleaseLifecycle(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", recorder.Code, recorder.Body.String())
	}
}

func TestHelmLifecycleRejectsUnknownJSONField(t *testing.T) {
	body := `{"action":"rollback","release":"demo","namespace":"default","revision":1,"unexpected":true}`
	request := httptest.NewRequest(http.MethodPost, "/api/helm-release", strings.NewReader(body))
	recorder := httptest.NewRecorder()
	helmReleaseLifecycle(recorder, request)
	if recorder.Code != http.StatusBadRequest {
		t.Fatalf("expected 400, got %d: %s", recorder.Code, recorder.Body.String())
	}
}

func TestHelmLifecycleRejectsInvalidRevisionBeforeExecution(t *testing.T) {
	body := `{"action":"rollback","release":"demo","namespace":"default","revision":0}`
	request := httptest.NewRequest(http.MethodPost, "/api/helm-release", strings.NewReader(body))
	recorder := httptest.NewRecorder()
	helmReleaseLifecycle(recorder, request)
	if recorder.Code != http.StatusBadRequest || !strings.Contains(recorder.Body.String(), "Revision") {
		t.Fatalf("expected revision error, got %d: %s", recorder.Code, recorder.Body.String())
	}
}

func TestHelmLifecycleRejectsInvalidTimeoutBeforeExecution(t *testing.T) {
	body := `{"action":"install","release":"demo","namespace":"default","chart":"repo/chart","timeoutSeconds":5}`
	request := httptest.NewRequest(http.MethodPost, "/api/helm-release", strings.NewReader(body))
	recorder := httptest.NewRecorder()
	helmReleaseLifecycle(recorder, request)
	if recorder.Code != http.StatusBadRequest || !strings.Contains(recorder.Body.String(), "15") {
		t.Fatalf("expected timeout error, got %d: %s", recorder.Code, recorder.Body.String())
	}
}
