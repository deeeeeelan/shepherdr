package chat

import (
	"os"
	"path/filepath"
	"strings"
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
	if len(messages) != 6 {
		t.Fatalf("messages = %d, want 6", len(messages))
	}
	if messages[0].Role != RoleSystem || messages[0].Blocks[0].Kind != BlockModel || messages[0].Blocks[0].Text != "deepseek-flash" {
		t.Fatalf("model change = %+v", messages[0])
	}
	if messages[1].Role != RoleUser || messages[1].Blocks[0].Text != "what is pwd" {
		t.Fatalf("first message = %+v", messages[1])
	}
	assistant := messages[2]
	if assistant.Role != RoleAssistant || assistant.Cost != 0.000222036 {
		t.Fatalf("assistant = %+v", assistant)
	}
	if len(assistant.Blocks) != 2 || assistant.Blocks[0].Kind != BlockThinking || assistant.Blocks[1].Kind != BlockToolCall {
		t.Fatalf("assistant blocks = %+v", assistant.Blocks)
	}
	if assistant.Blocks[1].Name != "bash" || assistant.Blocks[1].Args["command"] != "pwd" {
		t.Fatalf("tool call = %+v", assistant.Blocks[1])
	}
	if messages[3].Role != RoleTool || messages[3].Blocks[0].Text != "/home/dietpi" {
		t.Fatalf("tool result = %+v", messages[3])
	}
	if messages[5].Role != RoleUser || messages[5].Blocks[0].Text != "plain string content" {
		t.Fatalf("string content = %+v", messages[5])
	}
}

func TestParseResumesFromCursor(t *testing.T) {
	path := writeFixture(t)
	first, cursor, err := Parse(path, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(first) != 6 {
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

func sessionWithMessages(t *testing.T, count int) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "session.jsonl")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	if _, err := file.WriteString(`{"type":"session","id":"s1","timestamp":"2026-12-11T18:10:18.989Z"}` + "\n"); err != nil {
		t.Fatal(err)
	}
	for index := 0; index < count; index++ {
		line := `{"type":"message","id":"m` + itoa(index) + `","timestamp":"2026-12-11T18:10:34Z","message":{"role":"user","content":[{"type":"text","text":"message ` + itoa(index) + `"}]}}` + "\n"
		if _, err := file.WriteString(line); err != nil {
			t.Fatal(err)
		}
	}
	return path
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	digits := ""
	for value > 0 {
		digits = string(rune('0'+value%10)) + digits
		value /= 10
	}
	return digits
}

func TestTailReturnsTheNewestPage(t *testing.T) {
	path := sessionWithMessages(t, 10)
	page, err := Tail(path, 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 3 {
		t.Fatalf("messages = %d, want 3", len(page.Messages))
	}
	if page.Messages[0].ID != "m7" || page.Messages[2].ID != "m9" {
		t.Fatalf("page = %v", ids(page.Messages))
	}
	if page.Start == 0 {
		t.Fatal("tail page start = 0, want the offset of m7")
	}
	if page.End == 0 {
		t.Fatal("tail page end = 0, want the file size")
	}
}

func TestBeforeWalksBackwardsWithoutGaps(t *testing.T) {
	path := sessionWithMessages(t, 10)
	tailPage, err := Tail(path, 3)
	if err != nil {
		t.Fatal(err)
	}
	page, err := Before(path, tailPage.Start, 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Messages) != 3 {
		t.Fatalf("messages = %d, want 3", len(page.Messages))
	}
	if got := ids(page.Messages); got[0] != "m4" || got[2] != "m6" {
		t.Fatalf("page = %v", got)
	}
	if page.End != tailPage.Start {
		t.Fatalf("page end = %d, want %d", page.End, tailPage.Start)
	}
	older, err := Before(path, page.Start, 3)
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(older.Messages); got[0] != "m1" || got[2] != "m3" {
		t.Fatalf("older page = %v", got)
	}
	first, err := Before(path, older.Start, 3)
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(first.Messages); len(got) != 1 || got[0] != "m0" {
		t.Fatalf("first page = %v", got)
	}
	none, err := Before(path, first.Start, 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(none.Messages) != 0 {
		t.Fatalf("past the start = %v", ids(none.Messages))
	}
}

func ids(messages []Message) []string {
	values := make([]string, 0, len(messages))
	for _, message := range messages {
		values = append(values, message.ID)
	}
	return values
}

func TestParseTurnsCompactionIntoSystemMarker(t *testing.T) {
	path := writeFixture(t)
	line := `{"type":"compaction","id":"c1","parentId":"a2","timestamp":"2026-12-11T18:10:38.284Z","summary":"## Goal\\nShip the marker."}` + "\n"
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.WriteString(line); err != nil {
		t.Fatal(err)
	}
	file.Close()

	messages, _, err := Parse(path, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(messages) != 7 {
		t.Fatalf("messages = %d, want 7", len(messages))
	}
	last := messages[6]
	if last.Role != RoleSystem || len(last.Blocks) != 1 || last.Blocks[0].Kind != BlockCompaction {
		t.Fatalf("compaction marker = %+v", last)
	}
	if !strings.Contains(last.Blocks[0].Text, "Ship the marker.") {
		t.Fatalf("summary = %q", last.Blocks[0].Text)
	}
	if last.At.IsZero() {
		t.Fatal("compaction timestamp was dropped")
	}
}
