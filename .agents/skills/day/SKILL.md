---
name: day
description: Sal's start-of-day, mid-day and end-of-day routine in the home session. /day start, /day sync, /day end.
disable-model-invocation: true
---

# Day

Run the branch the argument names: `start`, `sync` or `end`. No argument: `start` before noon Eastern, `end` after 4pm, else `sync`.

Every branch opens with one command, run from the home session's folder:

```bash
~/.claude/skills/day/gather.sh <branch>
```

It prints the focuses, PRs moved, approved-unmerged PRs, review requests, reviews given, Friday's inbox and reminders, in-progress issues, Sal's wiki commits and listening dev ports. Work from that output. Add `mcp__ccd_session_mgmt__list_sessions` (limit 15) for chat states, and `list_events` (limit 10) only on a focus chat whose last report you have not seen.

The GitHub owner and repos it reads are in `local.env` beside it, which is ignored because this repo is public. Never write their names into a tracked file here.

## Files

| file | holds |
|---|---|
| `_unfiled/today.json` | the day's focuses; the band above the chat box reads it. Keep its shape: `date`, `topics[] {n, title, issue, issueKind?, chat, next}` |
| `_unfiled/topics.md` | the log. Backlog table first, then one `## Week of` section per week, newest last |
| `_unfiled/cloud-briefs-<date>.md` | overnight briefs, one file per day |

Log headings, exact, because `gather.sh` parses the last one:

```
### <Weekday> YYYY-MM-DD, log-on (HH:MM ET)
### <Weekday> YYYY-MM-DD, agreed
### <Weekday> YYYY-MM-DD, end of day (HH:MM ET)
```

## start

1. Gather. Append the `log-on` section: what moved since the last end of day, what is due, what carried over.
2. Report, in this order:
   - **Since last sign-off:** merged, closed, opened, per repo; overnight cloud results with their PR links.
   - **Waiting on you:** a table of due and overdue reminders (each with clear / snooze / keep), inbox asks, mentions, review requests newer than the last log, carried decisions.
   - **Options:** (A) yesterday's focuses, (B) your recommendation with its reason in one line, (C) something else.
3. Stop for Sal's pick. Done when he names the focuses.
4. On his pick: write `today.json` (new `date`, a fresh `next` per focus), append the `agreed` section, apply the reminder answers he gave. Then ask once: wake the focus chats?
5. On "wake": read `BRIEFS.md`, send one brief per focus chat other than this one.

A focus's chat is the one last active on that topic. Before waking, compare each `chat` in `today.json` against `list_sessions`; where another chat on the topic is newer, name both and ask which.

## sync

Gather, then one table: focus, done since log-on, left, whose move. Add chats waiting on Sal. No log entry, no `today.json` change.

## end

1. Gather. Read the last report of each focus chat.
2. Report:
   - One line of totals: PRs merged / closed / opened, reviews given.
   - A table: focus, done today, left.
   - **Left running:** each listening dev port with the chat that owns it, if known.
   - **Also open:** unanswered inbox asks, due reminders, chats waiting on Sal.
   - **Overnight candidates:** a numbered list, each one line with what done looks like. Only work that needs no decision from Sal.
3. Append the `end of day` section. Done when it is in `topics.md`.
4. If Sal picks candidates: read `BRIEFS.md` and follow its overnight section.
5. Fridays: move the week before last from `topics.md` to `_unfiled/archive/topics-<week>.md`, and prune Backlog rows whose work is done.

## Rules

- **Checked or attributed.** Each "done" or "left" line is either confirmed by `gather.sh` output or GitHub in this run, or says "per the chat".
- **A position is a question.** When Sal states a view on an inbox ask ("I'm fine with CT-n"), ask once whether to send it with `friday answer`; send only on yes.
- **Reminders move.** "Still waiting on <person>" snoozes that person's reminders three working days and says the date. "Clear rN" is `friday remind --done rN`; a note goes in with `--edit rN --text` first.
- **A date to come back to** becomes `friday remind`, in the same turn it is decided.
- **Relay by state.** A chat's note reaches Sal when it is finished, blocked or needs his decision, as: what is true, what he must decide, link to the chat.
- **Drafts only.** Briefs tell chats to keep PRs draft and to mark ready, merge or message people only on Sal's word.
