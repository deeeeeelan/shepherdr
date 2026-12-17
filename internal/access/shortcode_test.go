package access

import (
	"strings"
	"testing"
	"time"
)

func TestNewInvitationCodeIsTypeable(t *testing.T) {
	seen := map[string]bool{}
	for index := 0; index < 200; index++ {
		code, err := newInvitationCode()
		if err != nil {
			t.Fatal(err)
		}
		if len(code) != 10 {
			t.Fatalf("code %q has length %d, want 10", code, len(code))
		}
		for _, character := range code {
			if !strings.ContainsRune(invitationAlphabet, character) {
				t.Fatalf("code %q contains %q outside the alphabet", code, character)
			}
		}
		seen[code] = true
	}
	if len(seen) < 190 {
		t.Fatalf("only %d distinct codes in 200 draws", len(seen))
	}
}

func TestNormalizeInvitationTokenFoldsTyping(t *testing.T) {
	cases := map[string]string{
		"7k3m9qx2ab":     "7K3M9QX2AB",
		"7K3M-9QX2 AB":   "7K3M9QX2AB",
		"  7k3m9qx2ab  ": "7K3M9QX2AB",
	}
	for input, want := range cases {
		if got := NormalizeInvitationToken(input); got != want {
			t.Errorf("NormalizeInvitationToken(%q) = %q, want %q", input, got, want)
		}
	}
	legacy := strings.Repeat("a", 43)
	if got := NormalizeInvitationToken(legacy); got != legacy {
		t.Errorf("legacy token changed to %q", got)
	}
}

func TestNewInvitationUsesTheShortCode(t *testing.T) {
	now := time.Date(2026, 12, 17, 10, 0, 0, 0, time.UTC)
	code, record, err := newInvitation(now, "trust-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(code) != 10 {
		t.Fatalf("invitation code %q has length %d", code, len(code))
	}
	if record.Digest != digestToken(code) {
		t.Fatal("record digest does not match the code")
	}
	if !record.ExpiresAt.Equal(now.Add(InvitationLifetime)) {
		t.Fatalf("expires at %v", record.ExpiresAt)
	}
}
