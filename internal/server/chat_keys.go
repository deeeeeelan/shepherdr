package server

import (
	"context"
	"encoding/json"
	"net/http"
)

// chatKeySender presses one named key in a pane, the way a person would at
// the terminal. It drives pi's interactive dialogs from the chat view.
type chatKeySender interface {
	SendKeys(ctx context.Context, paneID, key string) error
}

// SetChatKeys offers the chat view a way to answer dialogs with keys.
func (s *Server) SetChatKeys(keys chatKeySender) {
	s.chatKeys = keys
}

type chatKeysRequest struct {
	Herdr string `json:"herdr"`
	Pane  string `json:"pane"`
	Key   string `json:"key"`
}

var chatDialogKeys = map[string]bool{"up": true, "down": true, "enter": true, "escape": true}

// chatKey presses one dialog key in a pane. Only the four navigation keys a
// select dialog reads are accepted, so the endpoint cannot type into a prompt.
func (s *Server) chatKey(writer http.ResponseWriter, request *http.Request) {
	if s.chatKeys == nil {
		writeChatError(writer, http.StatusBadRequest, "Keys need the Herdr TUI")
		return
	}
	var body chatKeysRequest
	decoder := json.NewDecoder(http.MaxBytesReader(writer, request.Body, 1<<12))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil {
		writeChatError(writer, http.StatusBadRequest, "Key must be JSON with herdr, pane and key")
		return
	}
	if body.Herdr != "" && body.Herdr != "tui" {
		writeChatError(writer, http.StatusBadRequest, "Keys need the Herdr TUI")
		return
	}
	if !validTerminalIdentity(body.Pane) {
		writeChatError(writer, http.StatusBadRequest, "pane must be named")
		return
	}
	if !chatDialogKeys[body.Key] {
		writeChatError(writer, http.StatusBadRequest, "key must be up, down, enter or escape")
		return
	}
	state, ok := s.chatState("tui")
	if !ok {
		writeChatError(writer, http.StatusNotFound, "Terminal unavailable")
		return
	}
	found := false
	for _, agent := range state.Snapshot.Agents {
		if agent.PaneID == body.Pane {
			found = true
			break
		}
	}
	if !found {
		writeChatError(writer, http.StatusConflict, "This pane has no recognized agent")
		return
	}
	if err := withCommitAuthority(request, func() error {
		return s.chatKeys.SendKeys(request.Context(), body.Pane, body.Key)
	}); err != nil {
		writeChatError(writer, http.StatusConflict, "Herdr refused the key: "+err.Error())
		return
	}
	writeChatJSON(writer, http.StatusOK, map[string]string{"status": "sent"})
}
