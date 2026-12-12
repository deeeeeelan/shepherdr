// Package chat turns an agent's own session transcript into chat messages.
//
// The terminal stream is not a transcript: wrapped lines, progress redraws and
// colour codes lose role and structure. pi writes every turn to a JSONL session
// file, and Herdr reports that path per pane, so the chat view reads it instead.
package chat

import (
	"bufio"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Block kinds the reader emits.
const (
	BlockText       = "text"
	BlockThinking   = "thinking"
	BlockToolCall   = "tool_call"
	BlockToolResult = "tool_result"
	BlockImage      = "image"
)

// Roles the reader emits.
const (
	RoleUser      = "user"
	RoleAssistant = "assistant"
	RoleTool      = "tool"
	RoleSystem    = "system"
)

const (
	maxBlockBytes  = 16 << 10
	maxImageBytes  = 2 << 20
	maxLineBytes   = 8 << 20
	maxMessagesOne = 500
)

// Block is one piece of a message.
type Block struct {
	Kind  string         `json:"kind"`
	Text  string         `json:"text,omitempty"`
	Name  string         `json:"name,omitempty"`
	Args  map[string]any `json:"args,omitempty"`
	Image string         `json:"image,omitempty"`
}

// Message is one chat turn.
type Message struct {
	ID     string    `json:"id"`
	Role   string    `json:"role"`
	At     time.Time `json:"at"`
	Cost   float64   `json:"cost,omitempty"`
	Model  string    `json:"model,omitempty"`
	Blocks []Block   `json:"blocks"`
}

// ErrUnsupported reports a session file this package cannot read.
var ErrUnsupported = errors.New("unsupported agent session")

// Parse reads messages from path, starting at byte offset off. It returns the
// messages in the new complete lines and the byte offset after them. A partial
// trailing line stays unread, so a growing file yields each message once.
func Parse(path string, off int64) ([]Message, int64, error) {
	if off < 0 {
		off = 0
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, off, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, off, err
	}
	size := info.Size()
	if off > size {
		// File was replaced or truncated; start over.
		off = 0
	}
	if _, err := file.Seek(off, 0); err != nil {
		return nil, off, err
	}
	reader := bufio.NewReaderSize(file, 64<<10)
	messages := make([]Message, 0, 16)
	cursor := off
	for len(messages) < maxMessagesOne {
		line, readErr := reader.ReadBytes('\n')
		if readErr != nil {
			// Keep the partial line for the next call.
			break
		}
		if len(line) > maxLineBytes {
			cursor += int64(len(line))
			continue
		}
		cursor += int64(len(line))
		message, ok := decodeLine(line)
		if ok {
			messages = append(messages, message)
		}
	}
	return messages, cursor, nil
}

type sessionLine struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Timestamp string          `json:"timestamp"`
	Message   json.RawMessage `json:"message"`
}

type sessionMessage struct {
	Role      string          `json:"role"`
	Content   json.RawMessage `json:"content"`
	Model     string          `json:"model"`
	Timestamp int64           `json:"timestamp"`
	Usage     *struct {
		Cost *struct {
			Total float64 `json:"total"`
		} `json:"cost"`
	} `json:"usage"`
}

type contentBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text"`
	Thinking  string          `json:"thinking"`
	Name      string          `json:"name"`
	Arguments json.RawMessage `json:"arguments"`
	Data      string          `json:"data"`
	MimeType  string          `json:"mimeType"`
	Source    *struct {
		Data      string `json:"data"`
		MediaType string `json:"media_type"`
	} `json:"source"`
}

func decodeLine(line []byte) (Message, bool) {
	trimmed := strings.TrimSpace(string(line))
	if trimmed == "" {
		return Message{}, false
	}
	var entry sessionLine
	if err := json.Unmarshal([]byte(trimmed), &entry); err != nil {
		return Message{}, false
	}
	if entry.Type != "message" || len(entry.Message) == 0 {
		return Message{}, false
	}
	var raw sessionMessage
	if err := json.Unmarshal(entry.Message, &raw); err != nil {
		return Message{}, false
	}
	message := Message{
		ID:    entry.ID,
		Role:  normalRole(raw.Role),
		At:    messageTime(entry.Timestamp, raw.Timestamp),
		Model: raw.Model,
	}
	if raw.Usage != nil && raw.Usage.Cost != nil {
		message.Cost = raw.Usage.Cost.Total
	}
	message.Blocks = decodeBlocks(raw.Content)
	if len(message.Blocks) == 0 {
		return Message{}, false
	}
	return message, true
}

func normalRole(role string) string {
	switch role {
	case "user":
		return RoleUser
	case "assistant":
		return RoleAssistant
	case "toolResult", "tool":
		return RoleTool
	case "system":
		return RoleSystem
	default:
		return RoleSystem
	}
}

func messageTime(stamp string, millis int64) time.Time {
	if millis > 0 {
		return time.UnixMilli(millis).UTC()
	}
	if parsed, err := time.Parse(time.RFC3339Nano, stamp); err == nil {
		return parsed.UTC()
	}
	return time.Time{}
}

func decodeBlocks(content json.RawMessage) []Block {
	if len(content) == 0 {
		return nil
	}
	var text string
	if err := json.Unmarshal(content, &text); err == nil {
		return blocksFromText(text)
	}
	var parts []contentBlock
	if err := json.Unmarshal(content, &parts); err != nil {
		return nil
	}
	blocks := make([]Block, 0, len(parts))
	for _, part := range parts {
		switch part.Type {
		case "text":
			blocks = append(blocks, Block{Kind: BlockText, Text: clip(part.Text, maxBlockBytes)})
		case "thinking":
			blocks = append(blocks, Block{Kind: BlockThinking, Text: clip(part.Thinking, maxBlockBytes)})
		case "toolCall":
			blocks = append(blocks, Block{Kind: BlockToolCall, Name: part.Name, Args: decodeArgs(part.Arguments)})
		case "toolResult":
			blocks = append(blocks, Block{Kind: BlockToolResult, Text: clip(part.Text, maxBlockBytes)})
		case "image":
			if data := imageData(part); data != "" {
				blocks = append(blocks, Block{Kind: BlockImage, Image: data})
			}
		}
	}
	return blocks
}

func blocksFromText(text string) []Block {
	if text == "" {
		return nil
	}
	return []Block{{Kind: BlockText, Text: clip(text, maxBlockBytes)}}
}

func decodeArgs(raw json.RawMessage) map[string]any {
	if len(raw) == 0 {
		return nil
	}
	var args map[string]any
	if err := json.Unmarshal(raw, &args); err == nil {
		return args
	}
	var text string
	if err := json.Unmarshal(raw, &text); err == nil && text != "" {
		return map[string]any{"raw": clip(text, maxBlockBytes)}
	}
	return nil
}

func imageData(block contentBlock) string {
	data, mime := block.Data, block.MimeType
	if block.Source != nil {
		if data == "" {
			data = block.Source.Data
		}
		if mime == "" {
			mime = block.Source.MediaType
		}
	}
	if data == "" || len(data) > maxImageBytes {
		return ""
	}
	if mime == "" {
		mime = "image/jpeg"
	}
	return "data:" + mime + ";base64," + data
}

func clip(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	return value[:limit] + "\n… truncated"
}

// Locate validates a Herdr agent session reference. Only absolute paths inside
// pi's session directory are accepted, so a pane cannot turn the endpoint into
// an arbitrary file reader.
func Locate(home, kind, value string) (string, error) {
	if kind != "path" || value == "" || !filepath.IsAbs(home) {
		return "", ErrUnsupported
	}
	if !filepath.IsAbs(value) {
		return "", ErrUnsupported
	}
	root := filepath.Join(home, ".pi", "agent", "sessions")
	resolvedRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", ErrUnsupported
	}
	resolved, err := filepath.EvalSymlinks(value)
	if err != nil {
		return "", ErrUnsupported
	}
	if !strings.HasPrefix(resolved, resolvedRoot+string(os.PathSeparator)) {
		return "", ErrUnsupported
	}
	if filepath.Ext(resolved) != ".jsonl" {
		return "", ErrUnsupported
	}
	return resolved, nil
}
