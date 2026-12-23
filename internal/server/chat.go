package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"

	"github.com/luiscleto/shepherdr/internal/chat"
	"github.com/luiscleto/shepherdr/internal/herdr"
)

// chatResponse is one poll of an agent transcript.
type chatResponse struct {
	Source     string         `json:"source"`
	Session    string         `json:"session,omitempty"`
	Title      string         `json:"title,omitempty"`
	Live       bool           `json:"live"`
	Agent      string         `json:"agent,omitempty"`
	Cursor     int64          `json:"cursor"`
	Start      int64          `json:"start"`
	HasMore    bool           `json:"has_more"`
	Messages   []chat.Message `json:"messages"`
	Reason     string         `json:"reason,omitempty"`
	Compacting bool           `json:"compacting,omitempty"`
}

// maxPromptBytes bounds one prompt from the chat composer.
const maxPromptBytes = 16 << 10

// chatPrompter submits a prompt to the agent in a pane.
type chatPrompter interface {
	Prompt(ctx context.Context, paneID, text string) error
}

// chatPaneReader reads one pane's visible terminal text.
type chatPaneReader interface {
	ReadPane(ctx context.Context, paneID string, lines int) (string, error)
}

// SetChatPaneReader offers the chat view a way to see a pane's visible screen,
// so it can show compaction progress before pi writes the compaction entry.
func (s *Server) SetChatPaneReader(reader chatPaneReader) {
	s.chatPaneReader = reader
}

// SetChatPrompter offers the chat composer a way to send. Only the Herdr TUI
// client is wired; without it the chat view stays read-only.
func (s *Server) SetChatPrompter(prompter chatPrompter) {
	s.chatPrompter = prompter
}

type chatSendRequest struct {
	Herdr string `json:"herdr"`
	Pane  string `json:"pane"`
	Text  string `json:"text"`
}

// chatSend submits one prompt to the agent in a pane.
func (s *Server) chatSend(writer http.ResponseWriter, request *http.Request) {
	if s.chatPrompter == nil {
		writeChatError(writer, http.StatusBadRequest, "Sending needs the Herdr TUI")
		return
	}
	var body chatSendRequest
	decoder := json.NewDecoder(http.MaxBytesReader(writer, request.Body, maxPromptBytes<<1))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil {
		writeChatError(writer, http.StatusBadRequest, "Prompt must be JSON with herdr, pane and text")
		return
	}
	if body.Herdr != "" && body.Herdr != "tui" {
		writeChatError(writer, http.StatusBadRequest, "Sending needs the Herdr TUI")
		return
	}
	if !validTerminalIdentity(body.Pane) {
		writeChatError(writer, http.StatusBadRequest, "pane must be named")
		return
	}
	if body.Text == "" || len(body.Text) > maxPromptBytes {
		writeChatError(writer, http.StatusBadRequest, "text must be 1 to 16384 bytes")
		return
	}
	if err := withCommitAuthority(request, func() error {
		return s.chatPrompter.Prompt(request.Context(), body.Pane, body.Text)
	}); err != nil {
		writeChatError(writer, http.StatusConflict, "Herdr refused the prompt: "+err.Error())
		return
	}
	writeChatJSON(writer, http.StatusOK, map[string]string{"status": "sent"})
}

// chatModel is one selectable model.
type chatModel struct {
	Provider string `json:"provider"`
	ID       string `json:"id"`
	Name     string `json:"name,omitempty"`
}

type chatModelsResponse struct {
	Models []chatModel `json:"models"`
	Reason string      `json:"reason,omitempty"`
}

type modelsStore struct {
	Models []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"models"`
}

// chatModels lists pi's known models. The file is optional: a missing or broken
// store yields no models rather than an error page.
func (s *Server) chatModels(writer http.ResponseWriter, request *http.Request) {
	path, err := s.piModelsPath()
	if err != nil {
		writeChatJSON(writer, http.StatusOK, chatModelsResponse{Models: []chatModel{}, Reason: "no model store"})
		return
	}
	file, err := os.Open(path)
	if err != nil {
		writeChatJSON(writer, http.StatusOK, chatModelsResponse{Models: []chatModel{}, Reason: "no model store"})
		return
	}
	defer file.Close()
	limited := io.LimitReader(file, 8<<20)
	var store map[string]modelsStore
	if err := json.NewDecoder(limited).Decode(&store); err != nil {
		writeChatJSON(writer, http.StatusOK, chatModelsResponse{Models: []chatModel{}, Reason: "model store unreadable"})
		return
	}
	models := make([]chatModel, 0, 32)
	for provider, entry := range store {
		for _, model := range entry.Models {
			if model.ID == "" {
				continue
			}
			models = append(models, chatModel{Provider: provider, ID: model.ID, Name: model.Name})
		}
	}
	sort.Slice(models, func(i, j int) bool {
		if models[i].Provider != models[j].Provider {
			return models[i].Provider < models[j].Provider
		}
		return models[i].ID < models[j].ID
	})
	writeChatJSON(writer, http.StatusOK, chatModelsResponse{Models: models})
}

// piModelsPath names pi's model store, inside the account home.
func (s *Server) piModelsPath() (string, error) {
	if !filepath.IsAbs(s.home) {
		return "", chat.ErrUnsupported
	}
	path := filepath.Join(s.home, ".pi", "agent", "models-store.json")
	if _, err := os.Stat(path); err != nil {
		return "", err
	}
	return path, nil
}

// chatMessages serves a pane's agent transcript as chat messages. The client
// polls with the last cursor; a growing file yields each message once.
func (s *Server) chatMessages(writer http.ResponseWriter, request *http.Request) {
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
	after := int64(0)
	if raw := request.URL.Query().Get("after"); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed < 0 {
			writeChatError(writer, http.StatusBadRequest, "after must be a byte offset")
			return
		}
		after = parsed
	}
	agent, session, ok := agentSession(state, pane, terminal)
	if !ok {
		writeChatJSON(writer, http.StatusOK, chatResponse{Reason: "no agent session", Cursor: after, Messages: []chat.Message{}})
		return
	}
	path, err := chat.Locate(s.home, session.Kind, session.Value)
	if err != nil {
		writeChatJSON(writer, http.StatusOK, chatResponse{Reason: "unsupported session", Agent: agent, Cursor: after, Messages: []chat.Message{}})
		return
	}
	livePath := path
	live := true
	if requested := request.URL.Query().Get("session"); requested != "" {
		elsewhere, ok := chat.SessionPath(filepath.Dir(livePath), requested)
		if !ok {
			writeChatError(writer, http.StatusBadRequest, "That conversation is not available here")
			return
		}
		if elsewhere != livePath {
			path = elsewhere
			live = false
		}
	}
	limit := chat.DefaultPageSize
	if raw := request.URL.Query().Get("limit"); raw != "" {
		parsed, parseErr := strconv.Atoi(raw)
		if parseErr != nil || parsed < 1 || parsed > chat.MaxPageSize {
			writeChatError(writer, http.StatusBadRequest, "limit must be 1 to 200")
			return
		}
		limit = parsed
	}
	before := int64(-1)
	if raw := request.URL.Query().Get("before"); raw != "" {
		parsed, parseErr := strconv.ParseInt(raw, 10, 64)
		if parseErr != nil || parsed < 0 {
			writeChatError(writer, http.StatusBadRequest, "before must be a byte offset")
			return
		}
		before = parsed
	}
	// Three reads share one route: earlier pages walk backwards, the first load
	// takes the tail only, and a poll continues from a cursor.
	var page chat.Page
	if before >= 0 {
		page, err = s.chatCache.PageBefore(path, before, limit)
	} else if after == 0 {
		page, err = s.chatCache.TailCached(path, limit)
	} else {
		messages, cursor, parseErr := chat.Parse(path, after)
		page = chat.Page{Messages: messages, Start: after, End: cursor}
		err = parseErr
	}
	if err != nil {
		writeChatError(writer, http.StatusInternalServerError, "Transcript unreadable")
		return
	}
	if page.Messages == nil {
		page.Messages = []chat.Message{}
	}
	compacting := false
	if live && s.chatPaneReader != nil {
		if screen, readErr := s.chatPaneReader.ReadPane(request.Context(), pane, 40); readErr == nil {
			compacting = chat.CompactionRunning(screen)
		}
	}
	writeChatJSON(writer, http.StatusOK, chatResponse{
		Source:     "session",
		Agent:      agent,
		Session:    filepath.Base(path),
		Title:      chat.SessionTitle(path),
		Live:       live,
		Cursor:     page.End,
		Start:      page.Start,
		HasMore:    before >= 0 && page.Start > 0 || before < 0 && after == 0 && page.Start > 0,
		Messages:   page.Messages,
		Compacting: compacting,
	})
}

func (s *Server) chatState(name string) (herdr.State, bool) {
	switch name {
	case "tui", "":
		if s.projector == nil {
			return herdr.State{}, false
		}
		return s.projector.Current(), true
	case "core":
		if s.coreProjector == nil {
			return herdr.State{}, false
		}
		return s.coreProjector.Current(), true
	default:
		return herdr.State{}, false
	}
}

func agentSession(state herdr.State, pane, terminal string) (string, herdr.AgentSession, bool) {
	if state.Connection != herdr.ConnectionLive || state.LastKnown {
		return "", herdr.AgentSession{}, false
	}
	for _, agent := range state.Snapshot.Agents {
		if agent.PaneID != pane || agent.TerminalID != terminal {
			continue
		}
		if agent.AgentSession == nil {
			return "", herdr.AgentSession{}, false
		}
		name := ""
		if agent.Agent != nil {
			name = *agent.Agent
		}
		return name, *agent.AgentSession, true
	}
	return "", herdr.AgentSession{}, false
}

func writeChatJSON(writer http.ResponseWriter, status int, value any) {
	body, err := json.Marshal(value)
	if err != nil {
		http.Error(writer, "chat unavailable", http.StatusInternalServerError)
		return
	}
	writer.Header().Set("Content-Type", "application/json")
	writer.Header().Set("Cache-Control", "no-store")
	writer.WriteHeader(status)
	_, _ = writer.Write(body)
}

func writeChatError(writer http.ResponseWriter, status int, message string) {
	writeChatJSON(writer, status, map[string]string{"error": message})
}

// boundRead keeps a chat read behind the same session lease as other protected
// reads, and commits nothing, because a read changes no state.
func (s *Server) boundRead(serve http.HandlerFunc) http.HandlerFunc {
	return func(writer http.ResponseWriter, request *http.Request) {
		s.boundReadRequest(serve, writer, request)
	}
}

func (s *Server) boundReadRequest(serve http.HandlerFunc, writer http.ResponseWriter, request *http.Request) {
	request, lease, ok := s.bindAccessRequest(request)
	if !ok {
		writeAccessError(writer, http.StatusUnauthorized, "Sign in again.")
		return
	}
	if lease == nil {
		serve(writer, request)
		return
	}
	defer lease.Close()
	defer cleanupBoundRequest(request)
	capture := newBufferedResponse()
	serve(capture, request)
	if err := withCommitAuthority(request, func() error {
		capture.Commit(writer)
		return nil
	}); err != nil {
		writeAccessError(writer, http.StatusUnauthorized, "Sign in again.")
	}
}
