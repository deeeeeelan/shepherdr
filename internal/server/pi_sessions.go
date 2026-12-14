package server

import (
	"net/http"
	"path/filepath"

	"github.com/luiscleto/shepherdr/internal/chat"
	"github.com/luiscleto/shepherdr/internal/herdr"
)

type piSessionsResponse struct {
	CWD      string             `json:"cwd"`
	Live     string             `json:"live,omitempty"`
	Sessions []chat.SessionInfo `json:"sessions"`
	Reason   string             `json:"reason,omitempty"`
}

// piSessions lists pi's stored conversations for the working directory of one
// pane, so the console can switch between them by path.
func (s *Server) piSessions(writer http.ResponseWriter, request *http.Request) {
	state, ok := s.chatState(request.URL.Query().Get("herdr"))
	if !ok {
		writeChatError(writer, http.StatusNotFound, "Terminal unavailable")
		return
	}
	pane := request.URL.Query().Get("pane")
	terminal := request.URL.Query().Get("terminal")
	if !validTerminalIdentity(pane) || !validTerminalIdentity(terminal) {
		writeChatError(writer, http.StatusBadRequest, "pane and terminal must be named")
		return
	}
	_, session, ok := agentSession(state, pane, terminal)
	if !ok {
		writeChatJSON(writer, http.StatusOK, piSessionsResponse{Sessions: []chat.SessionInfo{}, Reason: "no agent session"})
		return
	}
	livePath, err := chat.Locate(s.home, session.Kind, session.Value)
	if err != nil {
		writeChatJSON(writer, http.StatusOK, piSessionsResponse{Sessions: []chat.SessionInfo{}, Reason: "unsupported session"})
		return
	}
	cwd := paneCWD(state, pane, terminal)
	if cwd == "" {
		writeChatJSON(writer, http.StatusOK, piSessionsResponse{Sessions: []chat.SessionInfo{}, Reason: "no working directory"})
		return
	}
	sessions, err := chat.ListSessions(s.home, cwd)
	if err != nil {
		writeChatError(writer, http.StatusInternalServerError, "Conversations unreadable")
		return
	}
	live := filepath.Base(livePath)
	directory := chat.SessionsDir(s.home, cwd)
	for index := range sessions {
		sessions[index].Live = sessions[index].File == live
		if s.chatCache != nil {
			if summary, err := s.chatCache.SummaryOf(filepath.Join(directory, sessions[index].File)); err == nil {
				if summary.MessageCount > 0 {
					sessions[index].Messages = summary.MessageCount
				}
				if summary.Model != "" {
					sessions[index].Model = summary.Model
				}
				sessions[index].Cost = summary.CostTurn
				if !summary.LastAt.IsZero() {
					sessions[index].Updated = summary.LastAt
				}
			}
		}
	}
	writeChatJSON(writer, http.StatusOK, piSessionsResponse{CWD: cwd, Live: live, Sessions: sessions})
}

func paneCWD(state herdr.State, pane, terminal string) string {
	for _, candidate := range state.Snapshot.Panes {
		if candidate.PaneID == pane && candidate.TerminalID == terminal {
			return candidate.CWD
		}
	}
	return ""
}
