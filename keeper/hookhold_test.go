package main

import (
	"io"
	"net/http"
	"testing"
	"time"
)

// pre-hold (hook 7, hookhold.go): a main agent's call waits for AIB's answer and prints nothing; a subagent's call never asks; it never blocks.
func TestHookPreHold(t *testing.T) {
	asked := 0
	file := hookServer(t, func(w http.ResponseWriter, r *http.Request) {
		io.ReadAll(r.Body)
		asked++
		time.Sleep(200 * time.Millisecond) // a landing holding the folder
		signed(w, r, 200, `{}`)
	})
	start := time.Now()
	code, out, errb := runHook(t, "pre-hold", file, `{"tool_name":"Edit","tool_input":{"file_path":"a"}}`, 5*time.Second)
	if code != 0 || out != "" || errb != "" || asked != 1 || time.Since(start) < 200*time.Millisecond {
		t.Fatalf("main call: code %d out %q err %q asked %d after %v", code, out, errb, asked, time.Since(start))
	}
	code, out, _ = runHook(t, "pre-hold", file, `{"tool_name":"Edit","agent_id":"a1","tool_input":{}}`, 5*time.Second)
	if code != 0 || out != "" || asked != 1 {
		t.Fatalf("subagent call asked AIB: code %d out %q asked %d", code, out, asked)
	}
	start = time.Now()
	code, out, _ = runHook(t, "pre-hold", deadAddress(t), `{"tool_name":"Bash","tool_input":{"command":"x"}}`, 5*time.Second)
	if code != 0 || out != "" || time.Since(start) > 3*time.Second {
		t.Fatalf("AIB down: code %d out %q after %v", code, out, time.Since(start))
	}
}
