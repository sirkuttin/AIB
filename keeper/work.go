package main

// Is an agent channel working? With no client the keeper cannot ask AIB, so it watches the channel's own traffic (an ACP agent talks
// newline-delimited JSON-RPC on stdin/stdout): a `session/prompt` request AIB wrote that the agent has not answered yet is a turn in
// progress, and any output in the last --work-quiet (queued work, helpers still reporting, a tool still streaming) counts as working too.
// The orphan grace (--orphan-grace) never stops a working channel; an idle channel may be stopped when the grace runs out.

import (
	"bytes"
	"encoding/json"
	"sync"
	"time"
)

const (
	workMaxLine   = 1 << 20 // a longer line is never a prompt request or its answer: dropped, not buffered
	workMaxOutLen = 64 << 10
)

type workTracker struct {
	mu      sync.Mutex
	inBuf   []byte
	outBuf  []byte
	pending map[string]struct{} // ids of session/prompt requests with no answer yet
	lastOut time.Time
}

type rpcLine struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
}

// wrote sees what a client wrote to the channel's stdin.
func (w *workTracker) wrote(data []byte) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.inBuf = splitLines(w.inBuf, data, func(line []byte) {
		if !bytes.Contains(line, []byte("session/prompt")) {
			return
		}
		var m rpcLine
		if json.Unmarshal(line, &m) != nil || m.Method != "session/prompt" || len(m.ID) == 0 {
			return
		}
		if w.pending == nil {
			w.pending = map[string]struct{}{}
		}
		w.pending[string(m.ID)] = struct{}{}
	})
}

// output sees what the channel wrote to stdout or stderr.
func (w *workTracker) output(data []byte) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lastOut = time.Now()
	if len(w.pending) == 0 {
		w.outBuf = nil
		return
	}
	w.outBuf = splitLines(w.outBuf, data, func(line []byte) {
		if len(line) > workMaxOutLen || !bytes.Contains(line, []byte(`"id"`)) {
			return
		}
		var m rpcLine
		if json.Unmarshal(line, &m) == nil && m.Method == "" && len(m.ID) > 0 {
			delete(w.pending, string(m.ID)) // the answer (a result or an error) to a prompt request
		}
	})
}

// splitLines appends data to buf and calls fn for each complete line; the unfinished tail is returned (dropped past workMaxLine).
func splitLines(buf, data []byte, fn func([]byte)) []byte {
	buf = append(buf, data...)
	for {
		i := bytes.IndexByte(buf, '\n')
		if i < 0 {
			break
		}
		if i <= workMaxLine {
			fn(bytes.TrimSpace(buf[:i]))
		}
		buf = buf[i+1:]
	}
	if len(buf) > workMaxLine {
		return nil
	}
	return append([]byte(nil), buf...)
}

// working: a prompt is unanswered, or the channel wrote something within quiet.
func (w *workTracker) working(quiet time.Duration) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.pending) > 0 || (quiet > 0 && !w.lastOut.IsZero() && time.Since(w.lastOut) < quiet)
}
