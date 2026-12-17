package server

import (
	"strings"
	"testing"
)

func TestChatUploadPromptListsPathsAndText(t *testing.T) {
	prompt, err := chatUploadPrompt([]string{"/tmp/up/a.png", "/tmp/up/b.pdf"}, "please check")
	if err != nil {
		t.Fatal(err)
	}
	want := "User uploaded files:\n- /tmp/up/a.png\n- /tmp/up/b.pdf\n\nplease check"
	if prompt != want {
		t.Fatalf("prompt = %q, want %q", prompt, want)
	}
}

func TestChatUploadPromptRefusesEmptyAndControlCharacters(t *testing.T) {
	if _, err := chatUploadPrompt(nil, "text"); err == nil {
		t.Fatal("empty path list accepted")
	}
	prompt, err := chatUploadPrompt([]string{"/tmp/up/a.png"}, "clean\x1b[31mtext")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(prompt, "\x1b") {
		t.Fatalf("escape survived: %q", prompt)
	}
}
