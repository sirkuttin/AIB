package main

// AIB-keeper hook pre-hold <address file> (hook 7): a Claude chat's main-agent edit or shell call waits here while an AIB landing holds
// the chat's folder (agent work lifecycle design 3.3, R9: "pre-tool hooks wait").
//
// Claude Code runs it before Edit, Write, MultiEdit, NotebookEdit, Bash and PowerShell. A call made inside a subagent (the payload
// carries agent_id) works in its own worktree and is never held, so it passes here without asking AIB. For the main agent's call the
// forwarder asks AIB and AIB answers when no landing holds the folder (at once when none does), or when the landing ends or its own
// bound runs out. The answer is never read: it never blocks, never denies, never changes the call (AIB down, slow, wrong key or a
// missing key: exit 0 and the call runs at once; AIB not running means no landing is in progress).

import (
	"context"
	"encoding/json"
)

// preHold asks AIB to hold the call while a landing runs. Nothing is printed.
func (h *hookForwarder) preHold(input []byte) {
	var call struct {
		AgentID string `json:"agent_id"`
	}
	if json.Unmarshal(input, &call) != nil || call.AgentID != "" || h.key == "" || h.chat == "" {
		return
	}
	nonce, err := newHookNonce()
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), h.deadline)
	defer cancel()
	h.post(ctx, input, nonce)
}
