package events

import (
	"sync"
	"sync/atomic"
)

type Event struct {
	ID      uint64 `json:"id,omitempty"`
	Type    string `json:"type"`
	AgentID string `json:"agentId,omitempty"`
	Payload any    `json:"payload,omitempty"`
}

type Broker struct {
	mu   sync.RWMutex
	subs map[chan Event]struct{}
	seq  atomic.Uint64
}

func NewBroker() *Broker {
	return &Broker{
		subs: make(map[chan Event]struct{}),
	}
}

func (b *Broker) Subscribe() (<-chan Event, func()) {
	ch := make(chan Event, 32)
	b.mu.Lock()
	b.subs[ch] = struct{}{}
	b.mu.Unlock()

	var once sync.Once
	unsubscribe := func() {
		once.Do(func() {
			b.mu.Lock()
			if _, ok := b.subs[ch]; ok {
				delete(b.subs, ch)
				close(ch)
			}
			b.mu.Unlock()
		})
	}
	return ch, unsubscribe
}

func (b *Broker) Publish(ev Event) {
	if ev.ID == 0 {
		ev.ID = b.seq.Add(1)
	}
	b.mu.RLock()
	defer b.mu.RUnlock()

	for ch := range b.subs {
		select {
		case ch <- ev:
		default:
		}
	}
}
