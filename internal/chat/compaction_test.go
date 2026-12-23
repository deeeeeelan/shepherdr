package chat

import "testing"

func TestCompactionRunningMatchesPiProgressLine(t *testing.T) {
	cases := []struct {
		name  string
		screen string
		want  bool
	}{
		{"progress line", "── Compacting context… (escape to cancel) ──", true},
		{"ascii ellipsis", "Compacting context... (escape to cancel)", true},
		{"normal turn", "Confirmed then: the shimmer renders during a live reply.", false},
		{"empty", "", false},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := CompactionRunning(testCase.screen); got != testCase.want {
				t.Fatalf("CompactionRunning(%q) = %t, want %t", testCase.screen, got, testCase.want)
			}
		})
	}
}
