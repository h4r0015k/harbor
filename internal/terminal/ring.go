package terminal

const defaultScrollbackBytes = 256 * 1024

// ringBuffer stores the most recent N bytes written to a terminal without
// growing unboundedly or shifting backing arrays on every write.
type ringBuffer struct {
	buf  []byte
	cap  int
	head int
	full bool
}

func newRingBuffer(capacity int) *ringBuffer {
	if capacity <= 0 {
		capacity = defaultScrollbackBytes
	}
	return &ringBuffer{
		buf: make([]byte, capacity),
		cap: capacity,
	}
}

func (r *ringBuffer) Write(p []byte) {
	if len(p) == 0 {
		return
	}
	if len(p) >= r.cap {
		copy(r.buf, p[len(p)-r.cap:])
		r.head = 0
		r.full = true
		return
	}

	first := copy(r.buf[r.head:], p)
	if first < len(p) {
		copy(r.buf[0:], p[first:])
		r.full = true
	}
	r.head = (r.head + len(p)) % r.cap
	if r.head == 0 {
		r.full = true
	}
}

func (r *ringBuffer) Bytes() []byte {
	if !r.full {
		if r.head == 0 {
			return nil
		}
		out := make([]byte, r.head)
		copy(out, r.buf[:r.head])
		return out
	}

	out := make([]byte, r.cap)
	tail := r.cap - r.head
	copy(out, r.buf[r.head:])
	copy(out[tail:], r.buf[:r.head])

	start := 0
	for start < len(out) && start < 3 && (out[start]&0xC0) == 0x80 {
		start++
	}
	if r.cap >= 512 && start < len(out) && out[start] != '\x1b' {
		limit := start + 256
		if limit > len(out) {
			limit = len(out)
		}
		for i := start; i < limit; i++ {
			if out[i] == '\n' {
				start = i + 1
				break
			}
		}
	}
	return out[start:]
}
