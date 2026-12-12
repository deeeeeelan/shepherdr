package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/luiscleto/shepherdr/internal/herdr"
)

type recordingPrompter struct {
	pane string
	text string
	err  error
}

func (p *recordingPrompter) Prompt(_ context.Context, paneID, text string) error {
	p.pane, p.text = paneID, text
	return p.err
}

func chatSendServer(t *testing.T, prompter chatPrompter) *httptest.Server {
	t.Helper()
	application := New(nil, herdr.NewNotFollowedProjector(), nil, nil)
	if prompter != nil {
		application.SetChatPrompter(prompter)
	}
	return signInOffServer(t, application)
}

func postChatSend(t *testing.T, server *httptest.Server, body string) (*http.Response, string) {
	t.Helper()
	request, err := http.NewRequest(http.MethodPost, server.URL+"/api/chat/send", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Origin", server.URL)
	request.Header.Set("Content-Type", "application/json")
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	payload, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response, string(payload)
}

func TestChatSendSubmitsPrompt(t *testing.T) {
	prompter := &recordingPrompter{}
	server := chatSendServer(t, prompter)
	response, body := postChatSend(t, server, `{"herdr":"tui","pane":"w1:p2","text":"run the tests"}`)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, body %s", response.StatusCode, body)
	}
	if prompter.pane != "w1:p2" || prompter.text != "run the tests" {
		t.Fatalf("prompt = %q, %q", prompter.pane, prompter.text)
	}
	var payload map[string]string
	if err := json.Unmarshal([]byte(body), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["status"] != "sent" {
		t.Fatalf("body = %s", body)
	}
}

func TestChatSendRefusesBadInput(t *testing.T) {
	cases := []struct {
		name string
		body string
	}{
		{"empty text", `{"herdr":"tui","pane":"w1:p2","text":""}`},
		{"missing pane", `{"herdr":"tui","text":"hello"}`},
		{"core herdr", `{"herdr":"core","pane":"w1:p2","text":"hello"}`},
		{"unknown field", `{"herdr":"tui","pane":"w1:p2","text":"hello","extra":1}`},
		{"not json", `pane=w1:p2`},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			prompter := &recordingPrompter{}
			server := chatSendServer(t, prompter)
			response, body := postChatSend(t, server, testCase.body)
			if response.StatusCode == http.StatusOK {
				t.Fatalf("accepted %s: %s", testCase.name, body)
			}
			if prompter.pane != "" {
				t.Fatalf("prompt reached Herdr for %s", testCase.name)
			}
		})
	}
}

func TestChatSendWithoutPrompterRefuses(t *testing.T) {
	server := chatSendServer(t, nil)
	response, body := postChatSend(t, server, `{"herdr":"tui","pane":"w1:p2","text":"hello"}`)
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, body %s", response.StatusCode, body)
	}
}

func TestChatSendReportsHerdrRefusal(t *testing.T) {
	prompter := &recordingPrompter{err: &herdr.APIError{Code: "agent_not_found", Message: "agent target w9:p9 not found"}}
	server := chatSendServer(t, prompter)
	response, body := postChatSend(t, server, `{"herdr":"tui","pane":"w9:p9","text":"hello"}`)
	if response.StatusCode != http.StatusConflict {
		t.Fatalf("status = %d, body %s", response.StatusCode, body)
	}
	if !strings.Contains(body, "agent_not_found") {
		t.Fatalf("body = %s", body)
	}
}

func TestChatMessagesNeedsNamedTarget(t *testing.T) {
	server := chatSendServer(t, nil)
	request, err := http.NewRequest(http.MethodGet, server.URL+"/api/chat?herdr=tui", nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d", response.StatusCode)
	}
}
