package chat

import "strings"

// CompactionRunning reports whether a pane's visible terminal shows pi's
// compaction progress line. pi writes the compaction entry only when the work
// ends, so this is the only signal while /compact is still running.
func CompactionRunning(screen string) bool {
	return strings.Contains(strings.ToLower(screen), "compacting context")
}
