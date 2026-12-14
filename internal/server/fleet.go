package server

import (
	"encoding/json"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/luiscleto/shepherdr/internal/chat"
	"github.com/luiscleto/shepherdr/internal/herdr"
)

// paneCard is what a fleet row needs, assembled from Herdr and one transcript
// tail. It costs one cached read per pane, never a full session scan.
type paneCard struct {
	Pane           string  `json:"pane"`
	Terminal       string  `json:"terminal"`
	Workspace      string  `json:"workspace"`
	WorkspaceLabel string  `json:"workspace_label,omitempty"`
	TabLabel       string  `json:"tab_label,omitempty"`
	Title          string  `json:"title,omitempty"`
	Herdr          string  `json:"herdr"`
	Agent          string  `json:"agent,omitempty"`
	Status         string  `json:"status"`
	Model          string  `json:"model,omitempty"`
	Provider       string  `json:"provider,omitempty"`
	ContextUsed    int     `json:"context_used"`
	ContextLimit   int     `json:"context_limit"`
	ContextPercent float64 `json:"context_percent"`
	CostTurn       float64 `json:"cost_turn"`
	LastEvent      string  `json:"last_event,omitempty"`
	StalledSeconds int     `json:"stalled_seconds,omitempty"`
}

type fleetResponse struct {
	Herdr  string     `json:"herdr"`
	Cards  []paneCard `json:"cards"`
	Reason string     `json:"reason,omitempty"`
}

// stallAfter is how long a working agent may go quiet before a card says so.
const stallAfter = 2 * time.Minute

// fleet serves one payload covering every pane both Herdrs report.
func (s *Server) fleet(writer http.ResponseWriter, request *http.Request) {
	name := request.URL.Query().Get("herdr")
	cards := make([]paneCard, 0, 8)
	limits, err := s.contextLimits()
	if err != nil {
		limits = map[string]int{}
	}
	now := time.Now()
	appendState := func(state herdr.State, backend string) {
		if state.Connection != herdr.ConnectionLive || state.LastKnown {
			return
		}
		workspaces := map[string]string{}
		for _, workspace := range state.Snapshot.Workspaces {
			workspaces[workspace.WorkspaceID] = workspace.Label
		}
		tabs := map[string]string{}
		for _, tab := range state.Snapshot.Tabs {
			tabs[tab.TabID] = tab.Label
		}
		for _, agent := range state.Snapshot.Agents {
			cards = append(cards, s.card(agent, backend, limits, now, workspaces[agent.WorkspaceID], tabs[agent.TabID]))
		}
	}
	switch name {
	case "", "tui":
		if s.projector != nil {
			appendState(s.projector.Current(), string(herdr.BackendTUI))
		}
	case "core":
		if s.coreProjector != nil {
			appendState(s.coreProjector.Current(), string(herdr.BackendCore))
		}
	default:
		writeChatError(writer, http.StatusBadRequest, "herdr must be tui or core")
		return
	}
	writeChatJSON(writer, http.StatusOK, fleetResponse{Herdr: name, Cards: cards})
}

func (s *Server) card(agent herdr.AgentInfo, backend string, limits map[string]int, now time.Time, workspaceLabel, tabLabel string) paneCard {
	card := paneCard{
		Pane:           agent.PaneID,
		Terminal:       agent.TerminalID,
		Workspace:      agent.WorkspaceID,
		WorkspaceLabel: workspaceLabel,
		TabLabel:       tabLabel,
		Herdr:          backend,
		Status:         string(agent.AgentStatus),
	}
	if agent.Title != nil {
		card.Title = *agent.Title
	}
	if agent.Agent != nil {
		card.Agent = *agent.Agent
	}
	if agent.AgentSession == nil {
		return card
	}
	path, err := chat.Locate(s.home, agent.AgentSession.Kind, agent.AgentSession.Value)
	if err != nil {
		return card
	}
	if s.chatCache == nil {
		return card
	}
	summary, err := s.chatCache.SummaryOf(path)
	if err != nil {
		return card
	}
	card.Model = summary.Model
	card.Provider = summary.Provider
	card.ContextUsed = summary.ContextUsed
	card.CostTurn = summary.CostTurn
	if summary.LastAt.IsZero() == false {
		card.LastEvent = summary.LastAt.UTC().Format(time.RFC3339)
	}
	if limit := limits[summary.Provider+"/"+summary.Model]; limit > 0 {
		card.ContextLimit = limit
		card.ContextPercent = math.Round(float64(summary.ContextUsed)/float64(limit)*1000) / 10
	}
	if card.Status == "working" && !summary.LastAt.IsZero() {
		quiet := now.Sub(summary.LastAt)
		if quiet > stallAfter {
			card.StalledSeconds = int(quiet.Seconds())
		}
	}
	return card
}

// cacheStats reports the transcript cache budget and counters.
func (s *Server) cacheStats(writer http.ResponseWriter, request *http.Request) {
	if s.chatCache == nil {
		writeChatJSON(writer, http.StatusOK, chat.Stats{})
		return
	}
	writeChatJSON(writer, http.StatusOK, s.chatCache.Stats())
}

type contextStore struct {
	mutex   sync.Mutex
	path    string
	modTime time.Time
	limits  map[string]int
}

// contextLimits maps provider/model to its context window, rereading the store
// only when the file changes.
func (s *Server) contextLimits() (map[string]int, error) {
	if !filepath.IsAbs(s.home) {
		return nil, chat.ErrUnsupported
	}
	path := filepath.Join(s.home, ".pi", "agent", "models-store.json")
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	s.limitsMutex.Lock()
	if s.limits != nil && s.limitsPath == path && s.limitsMod.Equal(info.ModTime()) {
		limits := s.limits
		s.limitsMutex.Unlock()
		return limits, nil
	}
	s.limitsMutex.Unlock()

	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var store map[string]struct {
		Models []struct {
			ID            string `json:"id"`
			ContextWindow int    `json:"contextWindow"`
		} `json:"models"`
	}
	if err := json.NewDecoder(file).Decode(&store); err != nil {
		return nil, err
	}
	limits := map[string]int{}
	for provider, entry := range store {
		for _, model := range entry.Models {
			if model.ID != "" && model.ContextWindow > 0 {
				limits[provider+"/"+model.ID] = model.ContextWindow
			}
		}
	}
	s.limitsMutex.Lock()
	s.limits, s.limitsPath, s.limitsMod = limits, path, info.ModTime()
	s.limitsMutex.Unlock()
	return limits, nil
}
