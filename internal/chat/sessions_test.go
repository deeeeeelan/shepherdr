package chat

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSessionsDirFollowsPiNaming(t *testing.T) {
	home := "/home/dietpi"
	if got := SessionsDir(home, "/home/dietpi"); got != "/home/dietpi/.pi/agent/sessions/--home-dietpi--" {
		t.Fatalf("dir = %s", got)
	}
	if got := SessionsDir(home, "/tmp/memtest"); got != "/home/dietpi/.pi/agent/sessions/--tmp-memtest--" {
		t.Fatalf("dir = %s", got)
	}
}

func writeSessionFile(t *testing.T, directory, name, cwd, title string) {
	t.Helper()
	if err := os.MkdirAll(directory, 0o700); err != nil {
		t.Fatal(err)
	}
	body := `{"type":"session","id":"s1","timestamp":"2026-12-11T18:00:00.000Z","cwd":"` + cwd + `"}` + "\n" +
		`{"type":"message","id":"u1","timestamp":"2026-12-11T18:00:01.000Z","message":{"role":"user","content":[{"type":"text","text":"` + title + `"}]}}` + "\n" +
		`{"type":"message","id":"a1","timestamp":"2026-12-11T18:00:02.000Z","message":{"role":"assistant","content":[{"type":"text","text":"ok"}]}}` + "\n"
	if err := os.WriteFile(filepath.Join(directory, name), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestListSessionsFiltersByCwdAndOrdersNewestFirst(t *testing.T) {
	home := t.TempDir()
	directory := SessionsDir(home, "/work/project")
	writeSessionFile(t, directory, "2026-12-11T18-00-00-000Z_a.jsonl", "/work/project", "first conversation")
	writeSessionFile(t, directory, "2026-12-12T18-00-00-000Z_b.jsonl", "/work/project", "second conversation")
	// A stray file from another directory in the same folder must not appear.
	writeSessionFile(t, directory, "2026-12-13T18-00-00-000Z_c.jsonl", "/elsewhere", "wrong directory")

	sessions, err := ListSessions(home, "/work/project")
	if err != nil {
		t.Fatal(err)
	}
	if len(sessions) != 2 {
		t.Fatalf("sessions = %d, want 2", len(sessions))
	}
	if sessions[0].Title != "first conversation" && sessions[1].Title != "second conversation" {
		t.Fatalf("titles = %+v", sessions)
	}
}

func TestSessionPathRefusesTraversal(t *testing.T) {
	home := t.TempDir()
	directory := SessionsDir(home, "/work/project")
	writeSessionFile(t, directory, "a.jsonl", "/work/project", "one")
	if _, ok := SessionPath(directory, "a.jsonl"); !ok {
		t.Fatal("valid file refused")
	}
	for _, bad := range []string{"../a.jsonl", "sub/a.jsonl", "a.txt", "", "..%2fa.jsonl"} {
		if _, ok := SessionPath(directory, bad); ok {
			t.Fatalf("accepted %q", bad)
		}
	}
}
