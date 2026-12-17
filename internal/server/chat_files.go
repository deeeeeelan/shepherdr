package server

import (
	"errors"
	"net/http"
	"strings"

	"github.com/luiscleto/shepherdr/internal/herdr"
	"github.com/luiscleto/shepherdr/internal/uploads"
)

// chatUploadPrompt is the message an agent receives for files sent from the
// chat view. Herdr's prompt path takes text, so the files ride along as paths.
func chatUploadPrompt(paths []string, text string) (string, error) {
	if len(paths) == 0 {
		return "", errors.New("uploaded path list is empty")
	}
	var builder strings.Builder
	builder.WriteString("User uploaded files:\n")
	for _, path := range paths {
		if err := validateGeneratedPath(path); err != nil {
			return "", err
		}
		builder.WriteString("- ")
		builder.WriteString(path)
		builder.WriteByte('\n')
	}
	text = strings.TrimSpace(strings.ReplaceAll(text, "\x1b", ""))
	if text != "" {
		builder.WriteByte('\n')
		builder.WriteString(text)
	}
	return builder.String(), nil
}

// chatFileSend stages files selected in the chat composer and delivers their
// paths to the agent as a prompt. Unlike the terminal path it needs no terminal
// control: Herdr's agent.prompt owns delivery.
func (s *Server) chatFileSend(writer http.ResponseWriter, request *http.Request) {
	request, lease, ok := s.bindAccessRequest(request)
	if !ok {
		writeAccessError(writer, http.StatusUnauthorized, "Sign in again.")
		return
	}
	if lease != nil {
		defer lease.Close()
		defer cleanupBoundRequest(request)
	}
	if s.chatPrompter == nil || s.fileUploads == nil {
		writeUploadError(writer, http.StatusBadRequest, "Files need the Herdr TUI")
		return
	}
	switch request.URL.Query().Get("herdr") {
	case "", "tui":
	default:
		writeUploadError(writer, http.StatusBadRequest, "Files need the Herdr TUI")
		return
	}
	if !exactFileSendContentType(request) {
		writeUploadError(writer, http.StatusUnsupportedMediaType, "Files were not sent. Use application/octet-stream.")
		return
	}
	paced := paceUploadBody(writer, request, s.uploadMinRate)
	envelope, files, body, err := readTerminalFileRequest(request.Body, s.fileUploadLimit)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, errUploadTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		writeUploadError(writer, status, err.Error())
		return
	}
	if s.projector == nil {
		writeUploadError(writer, http.StatusConflict, "Files were not sent because the terminal list is unavailable.")
		return
	}
	state := s.projector.Current()
	if _, _, ok := agentSession(state, envelope.PaneID, envelope.TerminalID); !ok {
		writeUploadError(writer, http.StatusConflict, "Files were not sent because this terminal no longer has a recognized agent.")
		return
	}
	workspace := paneWorkspace(state, envelope.PaneID, envelope.TerminalID)
	label := workspaceLabel(state, workspace)
	if workspace == "" || workspace != envelope.WorkspaceID {
		writeUploadError(writer, http.StatusConflict, "Files were not sent because the exact target is stale.")
		return
	}
	validate := func() error {
		current := s.projector.Current()
		if _, _, ok := agentSession(current, envelope.PaneID, envelope.TerminalID); !ok {
			return errors.New("this terminal no longer has a recognized agent")
		}
		if paneWorkspace(current, envelope.PaneID, envelope.TerminalID) != workspace {
			return errors.New("this terminal moved")
		}
		return nil
	}
	result, sendErr := s.fileUploads.StageAndForward(request.Context(), workspace, label, files, paced.stop, validate, func(paths []string, validateStaged func() error) (uploads.ForwardResult, error) {
		if err := requireBodyEnd(body); err != nil {
			return uploads.NotSent, err
		}
		if err := validateStaged(); err != nil {
			return uploads.NotSent, err
		}
		if err := validate(); err != nil {
			return uploads.NotSent, err
		}
		prompt, err := chatUploadPrompt(paths, envelope.Text)
		if err != nil {
			return uploads.NotSent, err
		}
		if err := s.chatPrompter.Prompt(request.Context(), envelope.PaneID, prompt); err != nil {
			return uploads.NotSent, err
		}
		return uploads.Forwarded, nil
	})
	status := http.StatusOK
	message := "Files were sent."
	switch result {
	case uploads.Unknown:
		status = http.StatusBadGateway
		message = "The prompt was handed over, but forwarding could not be confirmed."
	case uploads.NotSent:
		status = http.StatusConflict
		message = "Files were not sent. Try again."
		if sendErr != nil {
			message = sendErr.Error()
		}
	}
	if sendErr != nil && result == uploads.NotSent {
		status = http.StatusConflict
		message = sendErr.Error()
	}
	if err := withCommitAuthority(request, func() error {
		writeUploadResult(writer, status, result, message)
		return nil
	}); err != nil {
		writeAccessError(writer, http.StatusUnauthorized, "Sign in again.")
	}
}

func paneWorkspace(state herdr.State, pane, terminal string) string {
	for _, candidate := range state.Snapshot.Panes {
		if candidate.PaneID == pane && candidate.TerminalID == terminal {
			return candidate.WorkspaceID
		}
	}
	return ""
}

func workspaceLabel(state herdr.State, workspace string) string {
	for _, candidate := range state.Snapshot.Workspaces {
		if candidate.WorkspaceID == workspace && candidate.Label != "" {
			return candidate.Label
		}
	}
	return workspace
}
