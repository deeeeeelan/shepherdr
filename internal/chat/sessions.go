package chat

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// SessionInfo gains Live when the caller knows the pane's active file.

// SessionInfo describes one stored conversation, for the picker.
type SessionInfo struct {
	File     string    `json:"file"`
	Title    string    `json:"title,omitempty"`
	Started  time.Time `json:"started"`
	Updated  time.Time `json:"updated"`
	Messages int       `json:"messages"`
	Model    string    `json:"model,omitempty"`
	Cost     float64   `json:"cost"`
	Live     bool      `json:"live,omitempty"`
}

// SessionsDir names pi's folder for one working directory. pi strips the
// leading separator, turns slashes and colons into dashes, and wraps the rest
// in double dashes.
func SessionsDir(home, cwd string) string {
	trimmed := strings.TrimPrefix(strings.TrimSuffix(cwd, "/"), "/")
	replacer := strings.NewReplacer("/", "-", "\\", "-", ":", "-")
	slug := "--" + replacer.Replace(trimmed) + "--"
	return filepath.Join(home, ".pi", "agent", "sessions", slug)
}

// ListSessions reads the conversations pi stored for one directory, newest
// first. Only files whose first line records this cwd are returned.
func ListSessions(home, cwd string) ([]SessionInfo, error) {
	directory := SessionsDir(home, cwd)
	entries, err := os.ReadDir(directory)
	if err != nil {
		return []SessionInfo{}, nil
	}
	sessions := make([]SessionInfo, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".jsonl" {
			continue
		}
		path := filepath.Join(directory, entry.Name())
		info, ok := readSessionInfo(path, cwd)
		if !ok {
			continue
		}
		info.File = entry.Name()
		sessions = append(sessions, info)
	}
	sort.Slice(sessions, func(i, j int) bool { return sessions[i].Updated.After(sessions[j].Updated) })
	return sessions, nil
}

// readSessionInfo reads the first lines for cwd and title, and the file's
// timestamps. It reads at most one small prefix, never the whole transcript.
func readSessionInfo(path, cwd string) (SessionInfo, bool) {
	file, err := os.Open(path)
	if err != nil {
		return SessionInfo{}, false
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil {
		return SessionInfo{}, false
	}
	prefix := make([]byte, 64<<10)
	read, _ := file.Read(prefix)
	lines := strings.Split(string(prefix[:read]), "\n")
	info := SessionInfo{Updated: stat.ModTime()}
	for index, line := range lines {
		if index > 200 || strings.TrimSpace(line) == "" {
			break
		}
		var entry struct {
			Type      string `json:"type"`
			Timestamp string `json:"timestamp"`
			CWD       string `json:"cwd"`
			Message   *struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			continue
		}
		if entry.Type == "session" {
			// A file stored elsewhere may record another cwd; keep only ours.
			if entry.CWD != "" && entry.CWD != cwd {
				return SessionInfo{}, false
			}
			if parsed, err := time.Parse(time.RFC3339Nano, entry.Timestamp); err == nil {
				info.Started = parsed
			}
			continue
		}
		if entry.Type != "message" || entry.Message == nil {
			continue
		}
		info.Messages += 1
		if info.Title == "" && entry.Message.Role == "user" {
			info.Title = titleFromContent(entry.Message.Content)
		}
	}
	return info, true
}

func titleFromContent(raw json.RawMessage) string {
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &parts); err != nil {
		var text string
		if err := json.Unmarshal(raw, &text); err == nil {
			return shortenTitle(text)
		}
		return ""
	}
	for _, part := range parts {
		if part.Type == "text" && strings.TrimSpace(part.Text) != "" {
			return shortenTitle(part.Text)
		}
	}
	return ""
}

func shortenTitle(text string) string {
	compact := strings.Join(strings.Fields(text), " ")
	if len([]rune(compact)) > 80 {
		return string([]rune(compact)[:80]) + "…"
	}
	return compact
}

// SessionPath resolves one file name inside a directory, refusing traversal.
func SessionPath(directory, file string) (string, bool) {
	if file == "" || strings.ContainsAny(file, "/\\") || filepath.Base(file) != file {
		return "", false
	}
	if filepath.Ext(file) != ".jsonl" {
		return "", false
	}
	path := filepath.Join(directory, file)
	if _, err := os.Stat(path); err != nil {
		return "", false
	}
	return path, true
}

// SessionTitle reads only the head of one transcript and returns its first
// user line, for the conversation picker and the chat header.
func SessionTitle(path string) string {
	file, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer file.Close()
	prefix := make([]byte, 64<<10)
	read, _ := file.Read(prefix)
	for index, line := range strings.Split(string(prefix[:read]), "\n") {
		if index > 200 || strings.TrimSpace(line) == "" {
			break
		}
		var entry struct {
			Type    string `json:"type"`
			Message *struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if err := json.Unmarshal([]byte(line), &entry); err != nil {
			continue
		}
		if entry.Type == "message" && entry.Message != nil && entry.Message.Role == "user" {
			if title := titleFromContent(entry.Message.Content); title != "" {
				return title
			}
		}
	}
	return ""
}
