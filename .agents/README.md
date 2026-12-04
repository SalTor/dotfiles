# Agent Instructions Layout

This repository uses `.agents/` as the canonical home for agent instructions and skills.

## Canonical files

- `.agents/AGENTS.md`
- `.agents/skills/*/SKILL.md`
- `.agents/techniques/*.md` — techniques linked from `AGENTS.md`
- `.agents/environment/*.md` — machine-specific failure modes linked from `AGENTS.md`

## How agents reach them

Symlinks point at the canonical files, so nothing is copied or synced:

- `~/.claude/CLAUDE.md` → `.agents/AGENTS.md`
- `~/.agents/AGENTS.md` → `.agents/AGENTS.md`
- `~/.agents/skills` → `.agents/skills`
- `~/.claude/skills` → `~/.agents/skills`
