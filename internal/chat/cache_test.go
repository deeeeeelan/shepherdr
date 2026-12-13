package chat

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCacheReadsOnlyWhatWasAppended(t *testing.T) {
	path := sessionWithMessages(t, 5)
	cache := NewCache(1 << 20)

	summary, err := cache.SummaryOf(path)
	if err != nil {
		t.Fatal(err)
	}
	if summary.MessageCount != 5 {
		t.Fatalf("messages = %d, want 5", summary.MessageCount)
	}
	first := cache.Stats()
	if first.Misses != 1 || first.Hits != 0 {
		t.Fatalf("first read stats = %+v", first)
	}

	// A second read of an unchanged file costs no scan.
	if _, err := cache.SummaryOf(path); err != nil {
		t.Fatal(err)
	}
	if stats := cache.Stats(); stats.Hits != 1 {
		t.Fatalf("hit stats = %+v", stats)
	}

	appendSessionLines(t, path, 2)
	summary, err = cache.SummaryOf(path)
	if err != nil {
		t.Fatal(err)
	}
	if summary.MessageCount != 7 {
		t.Fatalf("after append = %d, want 7", summary.MessageCount)
	}
}

func TestCachePagesBackwardsFromOffsets(t *testing.T) {
	path := sessionWithMessages(t, 10)
	cache := NewCache(1 << 20)

	tail, err := cache.TailCached(path, 3)
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(tail.Messages); len(got) != 3 || got[0] != "m7" {
		t.Fatalf("tail = %v", got)
	}
	page, err := cache.PageBefore(path, tail.Start, 3)
	if err != nil {
		t.Fatal(err)
	}
	if got := ids(page.Messages); len(got) != 3 || got[0] != "m4" || got[2] != "m6" {
		t.Fatalf("page = %v", got)
	}
	if page.End != tail.Start {
		t.Fatalf("page end = %d, want %d", page.End, tail.Start)
	}
}

func TestCacheNoticesACompactedFile(t *testing.T) {
	path := sessionWithMessages(t, 6)
	cache := NewCache(1 << 20)
	if summary, err := cache.SummaryOf(path); err != nil || summary.MessageCount != 6 {
		t.Fatalf("summary = %+v, %v", summary, err)
	}

	// Rewrite shorter, the way a session looks after compaction.
	rewritten := sessionWithMessages(t, 2)
	data, err := os.ReadFile(rewritten)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	summary, err := cache.SummaryOf(path)
	if err != nil {
		t.Fatal(err)
	}
	if summary.MessageCount != 2 {
		t.Fatalf("after rewrite = %d, want 2", summary.MessageCount)
	}
	offsets, err := cache.Offsets(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(offsets) != 2 {
		t.Fatalf("offsets = %d, want 2", len(offsets))
	}
}

func TestCacheEvictsWithinItsBudget(t *testing.T) {
	directory := t.TempDir()
	cache := NewCache(64)
	paths := make([]string, 0, 6)
	for index := 0; index < 6; index++ {
		path := filepath.Join(directory, "session-"+itoa(index)+".jsonl")
		copyFile(t, sessionWithMessages(t, 4), path)
		paths = append(paths, path)
		if _, err := cache.SummaryOf(path); err != nil {
			t.Fatal(err)
		}
	}
	if stats := cache.Stats(); stats.Bytes > stats.Max {
		t.Fatalf("cache over budget: %+v", stats)
	}
	if stats := cache.Stats(); stats.Entries >= len(paths) {
		t.Fatalf("nothing evicted: %+v", stats)
	}
}

func TestCacheSummaryCarriesContextAndCost(t *testing.T) {
	path := filepath.Join(t.TempDir(), "usage.jsonl")
	lines := `{"type":"message","id":"a1","timestamp":"2026-12-12T00:00:00Z","message":{"role":"assistant","model":"deepseek-flash","provider":"deepseek","content":[{"type":"text","text":"hi"}],"usage":{"input":100,"output":20,"cacheRead":900,"cost":{"total":0.25}}}}` + "\n"
	if err := os.WriteFile(path, []byte(lines), 0o600); err != nil {
		t.Fatal(err)
	}
	cache := NewCache(1 << 20)
	summary, err := cache.SummaryOf(path)
	if err != nil {
		t.Fatal(err)
	}
	if summary.Model != "deepseek-flash" || summary.Provider != "deepseek" {
		t.Fatalf("model = %+v", summary)
	}
	if summary.ContextUsed != 1000 {
		t.Fatalf("context used = %d, want 1000", summary.ContextUsed)
	}
	if summary.CostTurn != 0.25 {
		t.Fatalf("cost = %v", summary.CostTurn)
	}
}

func copyFile(t *testing.T, from, to string) {
	t.Helper()
	data, err := os.ReadFile(from)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(to, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func appendSessionLines(t *testing.T, path string, count int) {
	t.Helper()
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	for index := 0; index < count; index++ {
		line := `{"type":"message","id":"x` + itoa(index) + `","timestamp":"2026-12-12T00:00:00Z","message":{"role":"assistant","content":[{"type":"text","text":"more"}]}}` + "\n"
		if _, err := file.WriteString(line); err != nil {
			t.Fatal(err)
		}
	}
}
