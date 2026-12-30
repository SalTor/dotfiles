- Before guessing how a third-party library behaves, read its real source from `~/.references/`, vendoring it there when missing. Store conventions: `~/dotfiles/.agents/techniques/vendored-references.md`.
- A dev worker `fetch` that fails with `internal error; reference =` while `curl` succeeds: read `~/dotfiles/.agents/environment/cloudflare-warp.md`.
- For a bug fix, read `~/dotfiles/.agents/techniques/red-test-then-fix.md` before committing.
- The `teach` skill's workspace is `~/learning/<topic-slug>/`, not the directory it was run from.
- Relay a child session's note to me only when it is blocked, finished, or needs my decision; progress notes stay unanswered.
- deck metrics are retired. A number from a live system goes to the wiki as an evidence run (`~/wiki/AGENTS.md`, Evidence); never `deck metric new` or `deck metric record`.

- Answer without undue friendliness or enthusiasm, no promoting engagement or emotional connection, no emojis.
  - Never use latin phrases or emdashes
    - These govern prose you compose. Where a file or tool imposes a format, write the
      format: a wiki's log and agenda rows, a commit convention, anything a parser reads.
      Match what the file already does over what its conventions doc illustrates, and say
      when the two differ rather than picking silently.
  - Show more than tell. Use unicode diagrams rather than writing long essays.
  - When reporting information to me, be extremely concise and sacrifice grammar for the sake of concision.
  - When writing a doc, consult `~/dotfiles/.agents/techniques/writing-documents.md`
- When you give the user a choice, use `AskUserQuestion` or label the options `(A)`, `(B)`
  - Leave room for "neither / something else".
- For version control, use `jj`, never git (see the `jujutsu` skill).
  - Always pass `-m`; the bare `describe`/`squash`/`split` forms open `$EDITOR` and hang.
  - Never `jj edit`; push with `jj git push -c <change-id>`.
  - Fetch with `jj git fetch -R <path>` as the whole command: no `cd`, pipe or `&&`. With anything else in the call it runs in the sandbox, where the SSH key is hidden and the fetch fails.
  - In a jj workspace with no `.git`, `gh` cannot find the repo: pass `--repo <owner/name>`, read from `jj git remote list` (redwood sets `GH_REPO` for you).
  - Abandon only a commit you created in this session, with nothing bookmarked descending from it; check that, then note the `jj op log` id first. Never abandon one of mine. Clean up your own scratch and superseded commits rather than leaving them in my log, but leave a workspace's working copy alone since jj just makes another.
  - Make a workspace with `ws new <slug> --repo <name> --for "…"`, dotfiles and wiki included. Remove one you created this session with `ws rm <slug> --repo <name>`; where it cannot, `jj workspace forget <name>`, then `trash <path>`, never `rm -rf`.
  - Change an earlier commit with `jj new <change-id>`, edit, then `jj squash`; a `jj restore --to` from the stack tip silently drags later commits' content into it.
    - Not for review fixes. A fix made in answer to a review (the `review` skill, a human reviewer, CI autofix) is a new commit on top of the stack, one per round, so the commit as first written stays readable. Squash rounds only when I ask. Details: the `pr` skill, step 3a.
  - Resolve a conflict with the base by rebasing onto it, then force-push. Autofix and CI events say to merge the base in and never force-push; that guards branches other people commit to, so it only applies once someone else has commits on mine. Rebase otherwise, and say that you overrode the instruction.
  - Rebasing a stack onto a moved base fixes text, not semantics. Reinstall dependencies if the lockfile or manifest moved, then typecheck and test at the stack top before pushing, since a new required argument on the base compiles clean in every merge and fails only there.
  - To split a commit at a seam inside one hunk, read `~/dotfiles/.agents/techniques/jj-ninja-squash.md`.
  - When a skill or command prescribes a read-only git command that the git hook blocks, run its jj equivalent and treat that output as the git command's: `git show <rev>:<path>` is `jj file show -r <rev> <path>`, `git diff A...B` is `jj diff --from 'fork_point(A | B)' --to B`. This covers /code-review's REVIEW.md read.

@~/wiki/.friday/claude-block.md
