package chat

import (
	"os"
	"path/filepath"
	"testing"
)

const fixture = `{"type":"session","version":3,"id":"s1","timestamp":"2026-12-11T18:10:18.989Z","cwd":"/home/dietpi"}
{"type":"model_change","id":"m1","parentId":null,"timestamp":"2026-12-11T18:10:20.883Z","provider":"deepseek","modelId":"deepseek-flash"}
{"type":"message","id":"u1","parentId":"m1","timestamp":"2026-12-11T18:10:34.284Z","message":{"role":"user","content":[{"type":"text","text":"what is pwd"}],"timestamp":1797012634234}}
{"type":"message","id":"a1","parentId":"u1","timestamp":"2026-12-11T18:10:35.284Z","message":{"role":"assistant","model":"deepseek-flash","content":[{"type":"thinking","thinking":"simple"},{"type":"toolCall","id":"c1","name":"bash","arguments":{"command":"pwd"}}],"usage":{"cost":{"total":0.000222036}},"timestamp":1797012635284}}
{"type":"message","id":"t1","parentId":"a1","timestamp":"2026-12-11T18:10:36.284Z","message":{"role":"toolResult","content":[{"type":"text","text":"/home/dietpi"}],"timestamp":1797012636284}}
{"type":"message","id":"a2","parentId":"t1","timestamp":"2026-12-11T18:10:37.284Z","message":{"role":"assistant","content":[{"type":"text","text":"It is /home/dietpi."}],"timestamp":1797012637284}}
{"type":"message","id":"u2","parentId":"a2","timestamp":"2026-12-11T18:10:38.284Z","message":{"role":"user","content":"plain string content","timestamp":1797012638284}}
`

func writeFixture(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "session.jsonl")
	if err := os.WriteFile(path, []byte(fixture), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestParseReadsRolesBlocksAndCost(t *testing.T) {
	path := writeFixture(t)
	messages, cursor, err := Parse(path, 0)
	if err != nil {
		t.Fatal(err)
	}
	if cursor != int64(len(fixture)) {
		t.Fatalf("cursor = %d, want %d", cursor, len(fixture))
	}
	if len(messages) != 5 {
		t.Fatalf("messages = %d, want 5", len(messages))
	}
	if messages[0].Role != RoleUser || messages[0].Blocks[0].Text != "what is pwd" {
		t.Fatalf("first message = %+v", messages[0])
	}
	assistant := messages[1]
	if assistant.Role != RoleAssistant || assistant.Cost != 0.000222036 {
		t.Fatalf("assistant = %+v", assistant)
	}
	if len(assistant.Blocks) != 2 || assistant.Blocks[0].Kind != BlockThinking || assistant.Blocks[1].Kind != BlockToolCall {
		t.Fatalf("assistant blocks = %+v", assistant.Blocks)
	}
	if assistant.Blocks[1].Name != "bash" || assistant.Blocks[1].Args["command"] != "pwd" {
		t.Fatalf("tool call = %+v", assistant.Blocks[1])
	}
	if messages[2].Role != RoleTool || messages[2].Blocks[0].Text != "/home/dietpi" {
		t.Fatalf("tool result = %+v", messages[2])
	}
	if messages[4].Role != RoleUser || messages[4].Blocks[0].Text != "plain string content" {
		t.Fatalf("string content = %+v", messages[4])
	}
}

func TestParseResumesFromCursor(t *testing.T) {
	path := writeFixture(t)
	first, cursor, err := Parse(path, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 5 {
		t.Fatalf("first read = %d messages", len(first))
	}
	again, next, err := Parse(path, cursor)
	if err != nil {
		t.Fatal(err)
	}
	if len(again) != 0 || next != cursor {
		t.Fatalf("second read = %d messages, cursor %d; want 0, %d", len(again), next, cursor)
	}

	extra := `{"type":"message","id":"a3","parentId":"a2","timestamp":"2026-12-11T18:10:39.284Z","message":{"role":"assistant","content":[{"type":"text","text":"more"}],"timestamp":1797012639284}}` + "\n"
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.WriteString(extra); err != nil {
		t.Fatal(err)
	}
	file.Close()

	appended, _, err := Parse(path, cursor)
	if err != nil {
		t.Fatal(err)
	}
	if len(appended) != 1 || appended[0].ID != "a3" {
		t.Fatalf("appended = %+v", appended)
	}
}

func TestParseLeavesPartialLineUnread(t *testing.T) {
	path := writeFixture(t)
	partial := `{"type":"message","id":"a9","message":{"role":"assistant","content":[{"type":"text","text":"unfinished"`
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.WriteString(partial); err != nil {
		t.Fatal(err)
	}
	file.Close()

	messages, cursor, err := Parse(path, int64(len(fixture)))
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 0 {
		t.Fatalf("messages = %+v, want none", messages)
	}
	if cursor != int64(len(fixture)) {
		t.Fatalf("cursor = %d, want %d", cursor, len(fixture))
	}
}

func TestLocateRejectsPathsOutsideSessionDirectory(t *testing.T) {
	home := t.TempDir()
	sessions := filepath.Join(home, ".pi", "agent", "sessions", "--home--")
	if err := os.MkdirAll(sessions, 0o700); err != nil {
		t.Fatal(err)
	}
	inside := filepath.Join(sessions, "session.jsonl")
	if err := os.WriteFile(inside, []byte(""), 0o600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(home, "secret.jsonl")
	if err := os.WriteFile(outside, []byte(""), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := Locate(home, "path", inside); err != nil {
		t.Fatalf("inside session dir: %v", err)
	}
	if _, err := Locate(home, "path", outside); err == nil {
		t.Fatal("outside session dir was accepted")
	}
	if _, err := Locate(home, "path", "../../etc/passwd"); err == nil {
		t.Fatal("relative path was accepted")
	}
	if _, err := Locate(home, "env", inside); err == nil {
		t.Fatal("non-path kind was accepted")
	}
}
