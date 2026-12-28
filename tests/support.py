"""Shared helpers for the web API tests."""

import json

from finance_tracker import auth

# The real passcode hash is deliberately slow (600,000 rounds); tests don't need that.
auth.ITERATIONS = 1_000

PASSCODE = "246810"


def sign_in(client) -> None:
    """Set the passcode on a fresh app; the test client keeps the session cookie."""
    response = client.post("/api/auth/setup", json={"passcode": PASSCODE})
    assert response.status_code == 200, response.text


def ask_in_chat(client, question, about=None):
    """Ask in a new chat. Returns the streamed events, and the saved answer (None if it failed)."""
    chat = client.post("/api/chats", json={"about": about} if about else {}).json()
    response = client.post(f"/api/chats/{chat['id']}/messages", json={"content": question})
    assert response.status_code == 200, response.text
    events = [json.loads(line) for line in response.text.splitlines() if line.strip()]
    done = events[-1].get("done")
    return events, events[-1]["messages"][1] if done else None
