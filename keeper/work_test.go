package main

import (
	"strings"
	"testing"
	"time"
)

const promptLine = `{"jsonrpc":"2.0","id":7,"method":"session/prompt","params":{"sessionId":"s","prompt":[{"type":"text","text":"build it"}]}}` + "\n"

func spawnACP(t *testing.T, c *client, id string) int {
	t.Helper()
	return int(c.must("spawn", map[string]any{"channel": id, "command": agentBin, "args": []string{"acp"}, "cwd": t.TempDir()}, nil).num("pid"))
}

// Owner rule: closing AIB never stops a working chat. A turn that is still running when the grace ends keeps its channel and the
// keeper; only when the agent answers and goes quiet does the grace take it.
func TestOrphanGraceNeverStopsAChannelMidTurn(t *testing.T) {
	data := t.TempDir()
	k := startKeeper(t, data, "--orphan-after", "100ms", "--orphan-retry", "100ms", "--orphan-tries", "1", "--orphan-grace", "1s", "--work-quiet", "300ms")
	c := dial(t, k)
	busy := spawnACP(t, c, "busy")
	c.must("write", map[string]any{"channel": "busy", "epoch": 1}, []byte(promptLine)) // a turn starts, no answer yet
	c.nc.Close()                                                                       // AIB goes away mid-turn
	if k.waitExit(2500 * time.Millisecond) {
		t.Fatal("the keeper stopped a chat that is mid-turn when the grace ended")
	}
	if !processAlive(busy) {
		t.Fatal("the mid-turn channel was stopped")
	}
	if log := keeperLog(data); !strings.Contains(log, "1 channels are working and keep running") {
		t.Fatalf("keeper.log does not say the working channel was kept:\n%s", log)
	}
	// the turn ends (a client answers it from inside the test through the agent's stdin), then the grace takes the idle channel
	c2 := dial(t, k)
	c2.must("attach", map[string]any{"channel": "busy"}, nil)
	ep := c2.must("claim", map[string]any{"channel": "busy"}, nil).num("epoch")
	c2.must("write", map[string]any{"channel": "busy", "epoch": ep}, []byte("finish\n"))
	c2.nc.Close()
	if !k.waitExit(6 * time.Second) {
		t.Fatal("the keeper did not stop the channel once it was idle past the grace")
	}
	if log := keeperLog(data); !strings.Contains(log, "stopping 1 channels and exiting") {
		t.Fatalf("no stop line for the idle channel:\n%s", log)
	}
}

// Idle channels still stop after the grace, while a working one next to them keeps running.
func TestOrphanGraceStopsIdleChannelsButKeepsTheWorkingOne(t *testing.T) {
	data := t.TempDir()
	k := startKeeper(t, data, "--orphan-after", "100ms", "--orphan-retry", "100ms", "--orphan-tries", "1", "--orphan-grace", "1s", "--work-quiet", "300ms")
	c := dial(t, k)
	busy := spawnACP(t, c, "busy")
	idle := spawnACP(t, c, "idle")
	c.must("write", map[string]any{"channel": "busy", "epoch": 1}, []byte(promptLine))
	c.nc.Close()
	deadline := time.Now().Add(5 * time.Second)
	for processAlive(idle) && time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
	}
	if processAlive(idle) {
		t.Fatal("the idle channel was not stopped after the grace")
	}
	if !processAlive(busy) {
		t.Fatal("the working channel was stopped with the idle one")
	}
}

// A channel that only prints (a tool still streaming, helpers still reporting) is working while it keeps printing.
func TestOrphanGraceKeepsAChannelThatIsStillPrinting(t *testing.T) {
	data := t.TempDir()
	k := startKeeper(t, data, "--orphan-after", "100ms", "--orphan-retry", "100ms", "--orphan-tries", "1", "--orphan-grace", "800ms", "--work-quiet", "2s")
	c := dial(t, k)
	talker := int(spawnEcho(t, c, "talker").num("pid")) // prints {"ready":pid} at once
	c.nc.Close()
	time.Sleep(1200 * time.Millisecond) // past the grace, inside the 2 s of quiet
	if !processAlive(talker) {
		t.Fatal("a channel that wrote 1 s ago was stopped")
	}
	if !k.waitExit(8 * time.Second) {
		t.Fatal("the quiet channel was never stopped")
	}
}

func TestWorkTrackerReadsPromptsAndAnswers(t *testing.T) {
	var w workTracker
	if w.working(0) {
		t.Fatal("a new channel is working")
	}
	w.wrote([]byte(promptLine[:30]))
	w.wrote([]byte(promptLine[30:])) // split across writes
	if !w.working(0) {
		t.Fatal("an unanswered prompt is not work")
	}
	w.output([]byte(`{"jsonrpc":"2.0","method":"session/update","params":{"id":7}}` + "\n")) // a notification is not the answer
	if !w.working(0) {
		t.Fatal("a notification ended the turn")
	}
	w.output([]byte(`{"jsonrpc":"2.0","id":7,"result":{"stopReason":"end_turn"}}` + "\n"))
	if w.working(0) {
		t.Fatal("an answered prompt is still work")
	}
}
