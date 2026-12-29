# Briefs

## Wake brief (one per focus chat, via SendMessage, `to` = the chat's session id)

```
<Weekday> <MM-DD>: <focus> (<CT-n>) is focus <n> today<; any fixed time, e.g. a standup>.
From Sal's home session. Nothing here is a new decision from Sal<, except: ...>.
Do now: <the first concrete step, ending in something Sal can act on: a merge order, a go/no-go, a brief>.
Still his calls, put them to him again plainly: <open decisions, numbered>.
Context: <what changed elsewhere that this chat cannot see>.
Rules as before: PRs stay draft, nothing marked ready or merged, no messages to anyone, read-only queries, until Sal says so.
```

- First line stands alone: the receiving chat's person sees only that line as a preview.
- "Do now" asks for a report or a question, never a merge, a rebase of a held PR, or a send.
- Work one session was denied stays denied: route it to Sal.

## Overnight (end branch, after Sal picks)

1. Write each picked item to `_unfiled/cloud-briefs-<date>.md`: goal, repo and paths, what done looks like, and the shared rules: draft PRs only, branch `claude/<slug>`, no force-push to a shared branch, end with `## Handoff` on the PR (met / not proven / calls for Sal).
2. Wiki work (this repo): start it with `start_session`, target cloud.
3. Work in another repo: a cloud start from this session is refused. Send the brief's text to the chat that lives in that repo and ask it to propose the cloud session; Sal clicks the card.
4. Report which started, which wait on a card, and that cloud model and effort are the cloud default.
5. Next `start` reads each one's PR or `claude/<slug>` branch for its handoff; a branch with no handoff is reported as "stopped, no handoff".
