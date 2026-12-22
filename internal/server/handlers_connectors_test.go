package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"harbor/internal/model"
)

func TestConnectorCRUDInboundAuthAndOutboxFlow(t *testing.T) {
	s, _ := newTestServer(t, "")
	s.SetAuthToken("global-server-secret")

	// Empty list endpoints must serialize as [] (never null).
	for _, ep := range []string{"/api/connectors", "/api/connectors/inbox", "/api/connectors/outbox"} {
		r := httptest.NewRequest(http.MethodGet, ep, nil)
		r.Header.Set("Authorization", "Bearer global-server-secret")
		w := httptest.NewRecorder()
		s.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("GET %s status=%d", ep, w.Code)
		}
		if body := bytes.TrimSpace(w.Body.Bytes()); string(body) != "[]" {
			t.Fatalf("GET %s body=%q, want []", ep, string(body))
		}
	}

	// 1. Create a connector hook (requires global auth).
	createBody, _ := json.Marshal(model.CreateConnectorInput{
		ID:             "gchat",
		Name:           "Work Google Chat",
		DefaultCwd:     t.TempDir(),
		DefaultMode:    "inbox",
		OutboundType:   "cli",
		OutboundTarget: "cat",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/connectors", bytes.NewReader(createBody))
	req.Header.Set("Authorization", "Bearer global-server-secret")
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create connector status=%d body=%s", rec.Code, rec.Body.String())
	}
	var created model.ConnectorHook
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil || created.Token == "" {
		t.Fatalf("expected token on create, got %+v err=%v", created, err)
	}

	// 2. Inbound endpoint rejects invalid token even on loopback, accepts per-hook token.
	inPayload := []byte(`{"externalId":"thread-1","sender":"Arjun","title":"Bug in dev1","body":"Seeing 500s"}`)
	badReq := httptest.NewRequest(http.MethodPost, "/api/connectors/gchat/inbound", bytes.NewReader(inPayload))
	badReq.RemoteAddr = "127.0.0.1:12345"
	badReq.Header.Set("Authorization", "Bearer wrong")
	badRec := httptest.NewRecorder()
	s.ServeHTTP(badRec, badReq)
	if badRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for bad hook token, got %d", badRec.Code)
	}

	goodReq := httptest.NewRequest(http.MethodPost, "/api/connectors/gchat/inbound", bytes.NewReader(inPayload))
	goodReq.Header.Set("Authorization", "Bearer "+created.Token)
	goodRec := httptest.NewRecorder()
	s.ServeHTTP(goodRec, goodReq)
	if goodRec.Code != http.StatusCreated {
		t.Fatalf("expected 201 for valid hook token, got %d body=%s", goodRec.Code, goodRec.Body.String())
	}

	// 3. Test outbound connector endpoint.
	testReq := httptest.NewRequest(http.MethodPost, "/api/connectors/gchat/test", nil)
	testReq.Header.Set("Authorization", "Bearer global-server-secret")
	testRec := httptest.NewRecorder()
	s.ServeHTTP(testRec, testReq)
	if testRec.Code != http.StatusOK {
		t.Fatalf("test connector status=%d body=%s", testRec.Code, testRec.Body.String())
	}
	var testRes model.ConnectorTestResult
	if err := json.Unmarshal(testRec.Body.Bytes(), &testRes); err != nil || !testRes.OK {
		t.Fatalf("expected ok test result, got %+v err=%v", testRes, err)
	}
}
