package notifications

import (
	"context"
	"testing"
)

func TestManagerTestDeliversOneNoticeToTheNamedEndpoint(t *testing.T) {
	store, err := OpenStore(privateDir(t)+"/notifications.json", "mailto:operator@example.com")
	if err != nil {
		t.Fatal(err)
	}
	subscription := validSubscription(t, "https://push.example/endpoint", EventSettings{Blocked: true})
	if err := store.Upsert(subscription); err != nil {
		t.Fatal(err)
	}
	manager := NewManager(store, nil)
	sender := &captureSender{}
	manager.sender = sender

	if err := manager.Test(context.Background(), "https://push.example/endpoint"); err != nil {
		t.Fatal(err)
	}
	sends := sender.take()
	if len(sends) != 1 {
		t.Fatalf("sends = %d, want 1", len(sends))
	}
	if sends[0].event.Kind != EventTest {
		t.Fatalf("event = %+v", sends[0].event)
	}

	if err := manager.Test(context.Background(), "https://push.example/other"); err == nil {
		t.Fatal("unknown endpoint accepted")
	}
}

func TestEventTestIsAlwaysSelected(t *testing.T) {
	event := Event{Kind: EventTest}
	if !event.selected(EventSettings{}) {
		t.Fatal("test event needs a switch to be on")
	}
}
