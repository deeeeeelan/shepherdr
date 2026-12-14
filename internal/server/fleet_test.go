package server

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/luiscleto/shepherdr/internal/chat"
	"github.com/luiscleto/shepherdr/internal/herdr"
)

func fleetHome(t *testing.T, contextWindow int) string {
	t.Helper()
	home := t.TempDir()
	agentDirectory := filepath.Join(home, ".pi", "agent")
	if err := os.MkdirAll(filepath.Join(agentDirectory, "sessions", "--home--"), 0o700); err != nil {
		t.Fatal(err)
	}
	store := `{"deepseek":{"models":[{"id":"deepseek-flash","contextWindow":` + itoaTest(contextWindow) + `}]}}`
	if err := os.WriteFile(filepath.Join(agentDirectory, "models-store.json"), []byte(store), 0o600); err != nil {
		t.Fatal(err)
	}
	session := `{"type":"message","id":"a1","timestamp":"2026-12-12T10:00:00Z","message":{"role":"assistant","model":"deepseek-flash","provider":"deepseek","content":[{"type":"text","text":"done"}],"usage":{"input":100,"output":10,"cacheRead":900,"cost":{"total":0.2}}}}` + "\n"
	if err := os.WriteFile(filepath.Join(agentDirectory, "sessions", "--home--", "s.jsonl"), []byte(session), 0o600); err != nil {
		t.Fatal(err)
	}
	return home
}

func itoaTest(value int) string {
	digits := ""
	for value > 0 {
		digits = string(rune('0'+value%10)) + digits
		value /= 10
	}
	if digits == "" {
		return "0"
	}
	return digits
}

func fleetAgent(home string) herdr.AgentInfo {
	agentName := "pi"
	status := herdr.StatusWorking
	session := herdr.AgentSession{
		Kind:  "path",
		Value: filepath.Join(home, ".pi", "agent", "sessions", "--home--", "s.jsonl"),
	}
	return herdr.AgentInfo{
		Agent:        &agentName,
		AgentSession: &session,
		AgentStatus:  status,
		PaneID:       "w1:p2",
		TerminalID:   "term_a",
		WorkspaceID:  "w1",
	}
}

func TestFleetCardCarriesContextAndCost(t *testing.T) {
	home := fleetHome(t, 2000)
	application := &Server{home: home, chatCache: chat.NewCache(0)}
	now := time.Date(2026, 12, 12, 10, 5, 0, 0, time.UTC)
	card := application.card(fleetAgent(home), "tui", map[string]int{"deepseek/deepseek-flash": 2000}, now, "Root Agent", "1")

	if card.Agent != "pi" || card.Status != "working" {
		t.Fatalf("card = %+v", card)
	}
	if card.Model != "deepseek-flash" || card.ContextUsed != 1000 {
		t.Fatalf("usage = %+v", card)
	}
	if card.ContextPercent != 50 {
		t.Fatalf("percent = %v, want 50", card.ContextPercent)
	}
	if card.CostTurn != 0.2 {
		t.Fatalf("cost = %v", card.CostTurn)
	}
	// The session's last event is 10:00, so a working agent is quiet for 5 minutes.
	if card.StalledSeconds != 300 {
		t.Fatalf("stalled = %d, want 300", card.StalledSeconds)
	}
}

func TestFleetCardWithoutSessionStaysMinimal(t *testing.T) {
	home := fleetHome(t, 2000)
	application := &Server{home: home, chatCache: chat.NewCache(0)}
	agent := fleetAgent(home)
	agent.AgentSession = nil
	card := application.card(agent, "tui", map[string]int{}, time.Now(), "", "")
	if card.Model != "" || card.ContextUsed != 0 || card.ContextPercent != 0 {
		t.Fatalf("card = %+v", card)
	}
	if card.Pane != "w1:p2" || card.Status != "working" {
		t.Fatalf("card = %+v", card)
	}
}

func TestFleetCardIgnoresPathsOutsideSessions(t *testing.T) {
	home := fleetHome(t, 2000)
	application := &Server{home: home, chatCache: chat.NewCache(0)}
	agent := fleetAgent(home)
	agent.AgentSession = &herdr.AgentSession{Kind: "path", Value: "/etc/passwd"}
	card := application.card(agent, "tui", map[string]int{}, time.Now(), "", "")
	if card.Model != "" {
		t.Fatalf("read a file outside the session directory: %+v", card)
	}
}

func TestContextLimitsReadsTheModelStore(t *testing.T) {
	home := fleetHome(t, 4096)
	application := &Server{home: home}
	limits, err := application.contextLimits()
	if err != nil {
		t.Fatal(err)
	}
	if limits["deepseek/deepseek-flash"] != 4096 {
		t.Fatalf("limits = %v", limits)
	}
	// A second read serves the cached map.
	again, err := application.contextLimits()
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != len(limits) {
		t.Fatalf("second read = %v", again)
	}
}

func TestFleetHandlerRefusesAnUnknownHerdr(t *testing.T) {
	home := fleetHome(t, 1000)
	application := New(nil, herdr.NewNotFollowedProjector(), nil, nil)
	application.SetHome(home)
	server := signInOffServer(t, application)
	response, body := getSignInOff(t, server, server.URL+"/api/fleet?herdr=elsewhere")
	if response.StatusCode != 400 {
		t.Fatalf("status = %d, body %s", response.StatusCode, body)
	}
}

func getSignInOff(t *testing.T, server *httptest.Server, url string) (*http.Response, string) {
	t.Helper()
	request, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Origin", server.URL)
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	return response, string(body)
}
