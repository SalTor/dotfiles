---
name: pr
description: Create a pull/merge request (GitHub or GitLab), write or rewrite its description, or mark a draft one ready for review
---

# pr - Create a Pull/Merge Request

Create a GitHub PR (`gh`) or GitLab MR (`glab`). This covers reviewing changes, describing the change, pushing a branch, creating the PR/MR, and formatting the body without literal `\n` characters.

## Usage

```
/pr [base-branch]
```

Examples:
- `/pr main`
- `/pr main "fixes the 403 by dropping the country rule; edge B only"` (your notes; skips the ask)
- "open a PR" (defaults to repo conventions; ask for base if missing)

## Workflow

1. **Determine repo root**
   - Use current working directory or the repo containing recent file edits.

2. **Detect forge and CLI**
   - Read the `origin` remote's URL for the host.
   - The URL also gives the canonical repo slug for `gh --repo <owner>/<name>`, needed in a checkout where `gh` cannot infer the repo from local context.
   - If host is GitHub, use `gh`.
   - If host is GitLab, use `glab`.
   - Verify auth before creation:
     ```bash
     gh auth status
     glab auth status
     ```
   - If unauthenticated, ask user to authenticate before continuing.

3. **Review current change (align with review prompt)**
   - Read the working copy's status and its diff, uncolored.

3a. **Review the stack before it goes up**
   - Run the `review` skill on the range the PR will carry (trunk..`<branch>`). This step is done when a review of the current head's commits is in this conversation; a review of an earlier head covers only the commits it saw, so review the delta.
   - Report its findings and let the user decide which to fix before pushing.
   - If the user says to skip it, open the PR anyway and put `Not reviewed before opening.` in the body's testing section.
   - The same step gates `gh pr ready` / `glab mr update --ready` on a draft.

4. **Preserve commit descriptions unless explicitly asked to rewrite them**
   - Commits in the stack use [Scoped Commits](https://scopedcommits.com/) (`<scope>: <description>`). Keep them that way; never rewrite them into Conventional Commit format.
   - Only update a commit description if the user explicitly requests it or if the current description is clearly unusable for review.

4a. **Write the PR/MR title in [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) style**, unless the user asks for a different style:
   ```
   <type>[(scope)][!]: <description>
   ```
   - `type`: `feat` (a new capability for users or callers), `fix` (a bug fix), or one of `refactor`, `perf`, `docs`, `test`, `build`, `ci`, `chore`, `style`, `revert`. Pick it by reading the diff for what the PR does as a whole. The commits' scopes do not tell you the type.
   - `scope`: take it from the stack's Scoped Commit scopes. If they share one, use it; if they span several, use the area that covers them, or omit the scope.
   - `!` after the type/scope marks a breaking change; also add a `BREAKING CHANGE:` line to the body saying what breaks.
   - `description`: imperative, lowercase, no trailing period.
   - A spec/decision/ticket marker, when there is one, goes at the end: `feat(delivery-promise): show the cutoff countdown [spec:20260804-i59z]`.
   - Example: a stack of `consumer-api: delivery: add cutoff field` + `storefront: render cutoff countdown` gives `feat(delivery-promise): show the cutoff countdown`.

5. **Create or reuse a branch**
   - If the head commit has no branch, create one.
   - Prefer `saltor/` prefix for branch names.

6. **Push the branch** to `origin`.

7. **Check for a PR/MR template**
   - Look for template files in this order:
     - `docs/pull_request_template.md`
     - `docs/pull-request-template.md`
     - `pull-request-template.md`
     - `.github/pull_request_template.md`
     - `.github/PULL_REQUEST_TEMPLATE.md`
     - `.github/PULL_REQUEST_TEMPLATE/`
     - `PULL_REQUEST_TEMPLATE.md`
   - If a template exists, follow its structure exactly in the body.

8. **Ask the user to describe the change in their own words first**
   - Before drafting anything, ask once for the user's own account of the change, then stop for the answer. Rough is the point: bullets, fragments, one line. No formatting, no template, no polish.
   - Phrase it as a starting point, e.g. "Before I draft the body — how would you describe this change? Rough notes are fine, or say 'you write it' and I'll draft from the diff."
   - Skip the ask when the user already gave their framing: notes passed to `/pr`, a spec or issue they pointed at, or an explanation earlier in the conversation. Use that.
   - Accept a pass. If they decline or say go ahead, draft from the diff and the commit descriptions and move on. Do not ask twice.

9. **Build the body on the user's words**
   - Their notes are the source of intent. Keep their framing, their emphasis, and above all their *why* — the diff cannot supply that, and smoothing it into neutral summary prose loses it.
   - Fill the template's remaining sections from evidence: files touched, commands run, spec/issue IDs, screenshots.
   - Match their scale. Three bullets of notes make a three-bullet Summary. Do not pad to fill headings; leave inapplicable template sections empty or drop them.
   - Flag your additions. When the draft asserts something the user did not say — a risk, a rollback note, a claim about behavior — point it out when you show them the draft so they can correct it.
   - This governs the PR/MR body only. It is not license to rewrite commit descriptions (see step 4).
   - Shape: apply `~/dotfiles/.agents/techniques/writing-documents.md`, and match the length of the example for this PR's type in `~/code/tone-of-voice/pr-descriptions/` (`fix.md`, `feat.md`, `refactor.md`, `chore.md`).

9a. **Make the body skimmable**
   - Each section's first line answers its heading.
   - One fact per line. A paragraph runs two lines at most; anything longer becomes bullets or gets cut.
   - Several cases or issues go in a table (case → result, issue → browser), not a sentence.
   - The mechanism (root cause, library internals, alternatives rejected) lives in the commit message and the docs. The body gives it one line and a link.
   - Run the draft through the patterns in `~/dotfiles/.agents/skills/unslop/SKILL.md` (only the user can invoke that skill, so read the file and apply it).
   - Done when a reviewer who reads only the headings and each section's first line knows what changed, why, and what is unproven.

10. **Create PR/MR**
    - Ask for base branch if not provided.
    - Use a well-formed title/body.
    - **Avoid literal `\n` rendering issues** by using ANSI-C quoting or a here-doc.

    **GitHub (`gh`)**
    ```bash
    gh pr create --base <base> --head <name> \
      --title "<title>" \
      --body $'## Summary\n- item\n\n## Testing\n- command'
    ```

    **GitLab (`glab`)**
    ```bash
    glab mr create \
      --source-branch <name> \
      --target-branch <base> \
      --title "<title>" \
      --description $'## Summary\n- item\n\n## Testing\n- command'
    ```

11. **Change an existing body in place**
    - Any change to the body (a rewrite, a cleanup, a fix after the code changed): run steps 8, 9 and 9a on the new text first.
    - Also the fix when the body renders incorrectly.
    - GitHub:
      ```bash
      gh pr edit <number> --body $'...'
      ```
    - GitLab:
      ```bash
      glab mr update <iid> --description $'...'
      ```

## Notes / Learned Behavior

- Review before the PR exists (step 3a). Twice a session opened a PR with lint, typecheck and tests green but no review, and the user had to ask for one.
- Ask for the user's own description before drafting. A body written only from a diff describes what changed and guesses at why; their notes are the only reliable source of intent.
- Skim-check every body (step 9a), rewrites included. A 514-word body that narrated the root cause in paragraphs read as a wall of text; the same content at 295 words, with tables and a one-line why, did not.
