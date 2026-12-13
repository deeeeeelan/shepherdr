package chat

import (
	"bufio"
	"os"
	"sync"
	"time"
)

// Cache keeps what a console needs about a session file without re-reading it:
// every message offset seen so far, the newest usage, and the file's last bytes.
// A pane that grows only appends, so each refresh reads from where it stopped.
type Cache struct {
	mutex    sync.Mutex
	entries  map[string]*cacheEntry
	order    []string
	bytes    int
	maxBytes int
	hits     int
	misses   int
	now      func() time.Time
}

type cacheEntry struct {
	path       string
	size       int64
	modified   time.Time
	scanned    int64
	offsets    []int64
	tail       []byte
	summary    Summary
	lastAccess time.Time
}

// Summary is what a fleet card needs from a transcript.
type Summary struct {
	Model        string    `json:"model,omitempty"`
	Provider     string    `json:"provider,omitempty"`
	ContextUsed  int       `json:"context_used"`
	CostTurn     float64   `json:"cost_turn"`
	MessageCount int       `json:"message_count"`
	LastAt       time.Time `json:"last_at"`
}

const (
	// DefaultCacheBytes bounds everything the cache keeps in memory.
	DefaultCacheBytes = 32 << 20
	tailWindow        = 64 << 10
	maxCachedEntries  = 256
)

// NewCache returns a cache bounded by maxBytes. A value of zero uses the default.
func NewCache(maxBytes int) *Cache {
	if maxBytes <= 0 {
		maxBytes = DefaultCacheBytes
	}
	return &Cache{entries: map[string]*cacheEntry{}, maxBytes: maxBytes, now: time.Now}
}

// Stats reports cache size and lifetime counters, for the debug endpoint.
type Stats struct {
	Entries int `json:"entries"`
	Bytes   int `json:"bytes"`
	Max     int `json:"max_bytes"`
	Hits    int `json:"hits"`
	Misses  int `json:"misses"`
}

func (c *Cache) Stats() Stats {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return Stats{Entries: len(c.entries), Bytes: c.bytes, Max: c.maxBytes, Hits: c.hits, Misses: c.misses}
}

// refresh brings one entry up to date, reading only the appended bytes.
func (c *Cache) refresh(path string) (*cacheEntry, error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	entry, seen := c.entries[path]
	if seen {
		c.hits += 1
		if info.Size() < entry.size {
			// The file was rewritten, for example after compaction.
			entry.offsets = nil
			entry.scanned = 0
			entry.tail = nil
			entry.summary = Summary{}
		}
		if info.Size() == entry.size && info.ModTime().Equal(entry.modified) {
			entry.lastAccess = c.now()
			return entry, nil
		}
	} else {
		c.misses += 1
		entry = &cacheEntry{path: path}
		c.entries[path] = entry
	}
	if err := c.scan(entry, info.Size()); err != nil {
		return nil, err
	}
	entry.size = info.Size()
	entry.modified = info.ModTime()
	entry.lastAccess = c.now()
	c.bytes = c.measure()
	c.evict()
	return entry, nil
}

// scan reads from the last scanned offset to size, noting each message start and
// keeping the newest usage and the last tailWindow bytes.
func (c *Cache) scan(entry *cacheEntry, size int64) error {
	file, err := os.Open(entry.path)
	if err != nil {
		return err
	}
	defer file.Close()
	if _, err := file.Seek(entry.scanned, 0); err != nil {
		return err
	}
	reader := bufio.NewReaderSize(file, 64<<10)
	position := entry.scanned
	var tail []byte
	for {
		line, readErr := reader.ReadBytes('\n')
		if readErr != nil {
			break
		}
		if _, ok := decodeLine(line); ok {
			entry.offsets = append(entry.offsets, position)
			applySummary(entry, line)
		}
		position += int64(len(line))
		tail = appendTail(tail, line...)
	}
	if len(tail) > 0 {
		entry.tail = appendTail(entry.tail, tail...)
	}
	entry.scanned = position
	return nil
}

func appendTail(existing []byte, addition ...byte) []byte {
	combined := append(existing, addition...)
	if len(combined) <= tailWindow {
		return combined
	}
	return combined[len(combined)-tailWindow:]
}

func applySummary(entry *cacheEntry, line []byte) {
	message, ok := decodeLine(line)
	if !ok {
		return
	}
	entry.summary.MessageCount += 1
	if !message.At.IsZero() {
		entry.summary.LastAt = message.At
	}
	if message.Role != RoleAssistant {
		return
	}
	if message.Model != "" {
		entry.summary.Model = message.Model
	}
	if message.Provider != "" {
		entry.summary.Provider = message.Provider
	}
	if message.ContextUsed > 0 {
		entry.summary.ContextUsed = message.ContextUsed
	}
	if message.Cost > 0 {
		entry.summary.CostTurn = message.Cost
	}
}

func (c *Cache) measure() int {
	total := 0
	for _, entry := range c.entries {
		total += len(entry.tail) + len(entry.offsets)*8
	}
	return total
}

// evict drops the least recently used entries until the budget fits.
func (c *Cache) evict() {
	if c.bytes <= c.maxBytes {
		return
	}
	type aged struct {
		path string
		at   time.Time
	}
	var entries []aged
	for path, entry := range c.entries {
		entries = append(entries, aged{path, entry.lastAccess})
	}
	for c.bytes > c.maxBytes && len(entries) > 0 {
		oldest := 0
		for index := 1; index < len(entries); index++ {
			if entries[index].at.Before(entries[oldest].at) {
				oldest = index
			}
		}
		delete(c.entries, entries[oldest].path)
		entries = append(entries[:oldest], entries[oldest+1:]...)
		c.bytes = c.measure()
	}
}

// SummaryOf returns the newest usage and model for one session file.
func (c *Cache) SummaryOf(path string) (Summary, error) {
	c.mutex.Lock()
	entry, err := c.refresh(path)
	c.mutex.Unlock()
	if err != nil {
		return Summary{}, err
	}
	return entry.summary, nil
}

// Offsets lists message start offsets, oldest first. The cache indexes only
// forward, so paging backwards costs a slice read rather than a file scan.
func (c *Cache) Offsets(path string) ([]int64, error) {
	c.mutex.Lock()
	entry, err := c.refresh(path)
	c.mutex.Unlock()
	if err != nil {
		return nil, err
	}
	offsets := make([]int64, len(entry.offsets))
	copy(offsets, entry.offsets)
	return offsets, nil
}

// TailCached returns the newest limit messages using the offset index.
func (c *Cache) TailCached(path string, limit int) (Page, error) {
	if limit <= 0 {
		limit = DefaultPageSize
	}
	offsets, err := c.Offsets(path)
	if err != nil {
		return Page{}, err
	}
	if len(offsets) == 0 {
		return Page{Messages: []Message{}}, nil
	}
	first := 0
	if len(offsets) > limit {
		first = len(offsets) - limit
	}
	return c.page(path, offsets[first], len(offsets)-first)
}

// PageBefore returns up to limit messages that start before offset.
func (c *Cache) PageBefore(path string, before int64, limit int) (Page, error) {
	if limit <= 0 {
		limit = DefaultPageSize
	}
	if before <= 0 {
		return Page{Messages: []Message{}}, nil
	}
	offsets, err := c.Offsets(path)
	if err != nil {
		return Page{}, err
	}
	end := 0
	for end < len(offsets) && offsets[end] < before {
		end += 1
	}
	if end == 0 {
		return Page{Messages: []Message{}, End: before}, nil
	}
	first := 0
	if end > limit {
		first = end - limit
	}
	page, err := c.page(path, offsets[first], end-first)
	if err != nil {
		return Page{}, err
	}
	// The page ends where the caller asked, not where parsing stopped.
	page.End = before
	return page, nil
}

func (c *Cache) page(path string, start int64, count int) (Page, error) {
	messages, cursor, err := Parse(path, start)
	if err != nil {
		return Page{}, err
	}
	if count < len(messages) {
		messages = messages[:count]
	}
	return Page{Messages: messages, Start: start, End: cursor}, nil
}
