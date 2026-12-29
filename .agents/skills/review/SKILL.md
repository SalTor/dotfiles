---
name: review
description: Review a range of commits from a staff-engineering perspective by fanning the review out to multiple focused subagents (one per review lens) plus a generalist, having the lenses cross-examine each other's findings, then merging what survives
---

# review - Commit Range Review (multi-lens subagent fan-out)

Review a range of commits and produce a staff-engineering review. **The actual reviewing is always performed by subagents, and always by more than one.** The top-level agent resolves the target, picks the review lenses, dispatches one subagent per lens, then merges and relays their findings.

## Usage

```text
/review [range]
```

Examples:
- `/review` → defaults to everything between trunk and the current revision
- `/review <revision>` → that one commit
- `/review <branch>` → everything between trunk and that branch

`range` is a revision, a branch, or a range expression in the repo's VCS. If none is given, default to trunk..current.

## Why

- Each lens arrives with one question, so it finds what a generalist skims past; the generalist still runs for what falls between lenses.
- A fresh subagent is independent of the reasoning that produced the code, and keeps diff reading out of the main context.
- A lens that raised a finding is its worst judge, so cross-examination puts each serious finding before a lens that did not raise it.

## Files beside this one

| file | read by |
| --- | --- |
| `lens-prompt.md` | every lens agent: steps, evidence bar, return format |
| `lenses/<name>.md` | the lens it names, when the catalog points to it |
| `cross-examine.md` | each examiner in step 6 |
| `ledger.py` | you, in steps 1 and 8 |

Pass these paths to the subagents; do not copy their text into prompts.

## Workflow

The top-level agent does steps 1-4, the routing in step 6, and steps 7-8. It does **not** read diffs or form findings itself.

### 1. Resolve the target range

- If the user gives a range, use it verbatim. Otherwise default to trunk..current.
- Validate it resolves to at least one commit by listing its log.
- If empty or invalid, report that and stop. Don't dispatch subagents for nothing.
- Check which commits were already reviewed. Run `python3 <this skill's folder>/ledger.py check <id>...` with each commit's revision id. It prints one status per commit:
  - `reviewed`: the same diff was reviewed and the base has not changed any file it touches. Drop the commit from the review.
  - `stale-base`: the same diff was reviewed, but the base has since changed files it touches. Review it again, and tell the lenses that the diff was already reviewed and the risk is in how it meets the new base.
  - `edited`: an earlier version was reviewed. Review it, and point the lenses at what changed since the reviewed commit the line names (`jj interdiff --from <old> --to <id>`, or `git range-diff`).
  - `new`: review it.
- If every commit is `reviewed`, report that with the dates and lenses from the ledger, and stop unless the user asks for a fresh review.

### 2. Enumerate the stack and survey the diff shape

- List the commits' revision ids, oldest first.
- Get the shape of the change without reading it: the diff stat for the range and each commit's description. File paths and line counts are enough to pick lenses.
- Read only the stat and the descriptions here. Resist opening the diff itself; that is the subagents' job.

### 3. Gather shared context once

Fetch what every lens would otherwise fetch separately, and write it to a temp file the subagents read.

- Existing PR/MR feedback, so no lens relitigates settled discussion. Detect the forge from the `origin` remote's URL.
  - **GitHub** (`prctx`), from the range's branch or with an explicit `<number>`:
    ```bash
    prctx [<number>] --all --full
    ```
  - **GitLab** (`glab`):
    ```bash
    glab mr view [<iid>] --comments
    ```
- The project's reviewer checklist, if there is one: a **`REVIEW.md`** at the repo root. Note its path for the subagents rather than reading it yourself.
- Related work on the wiki's board, so no lens reviews the diff blind to what teammates are building or just rebuilt. Run this when `command -v friday` succeeds and the repo's name (the last segment of its remote URL, without `.git`) is a key of `repos` in the vault's `.friday/config.json`. Write the range's changed file paths, one per line, to a temp file (`mktemp`), then:
  ```bash
  friday domains --repo <name> --paths - < <paths-file>
  doms=$(friday domains --repo <name> --paths - --names < <paths-file>)
  [ -n "$doms" ] && friday list --domain "$doms" --recent 30d
  ```
  The first prints the domains the diff hits and the wiki pages to read (paths under the vault root it names); the third prints the open issues in those domains and those finished in the last 30 days, with assignee and title. Copy both outputs into the scratch file under a `## Related work` heading. Do not read the pages or the issues yourself; that is the Related work lens's job. If `friday` is missing, the repo has no domains, or the lookup returns nothing, write that under the heading and do not pick the lens.
- Write the PR body and the comment threads to a scratch file (`mktemp`), and pass that path to every subagent. If no PR/MR exists (pre-push or local-only stack), say so and skip the PR part; the related-work section still goes in.

### 4. Pick the review lenses

Choose **2 to 6 lenses** for this diff. One is always the generalist. Pick the rest from the catalog below by matching the diff's actual shape from step 2, and don't pick a lens whose trigger the diff doesn't hit. Six focused agents on a two-line change is waste; three on a 40-file stack is a miss. Every lens agent starts near 90k tokens of context before it reads a line, so each extra lens has a real cost.

Sizing guide, by changed lines in the `--stat` total: under 50 → generalist + 1. Single change up to a few hundred lines → generalist + 2. Multi-file feature → generalist + 3 or 4. Large or cross-cutting stack → generalist + 5, or fan out per commit with a smaller lens set each.

**Re-review.** When this conversation already reviewed an earlier head of the same change, review only what moved: the diff between the reviewed commit's changes and the new commit's changes (not the plain tree diff, which also carries whatever a rebase brought in), sized by the guide above on that delta's line count. Name the reviewed commit in the base prompt so the lenses read the delta, and pass the earlier report's findings so they check whether each fix landed. A full re-review is for a rewrite, not for follow-up fixes.

**Lens catalog.** A lens with a file in the third column gets that file's path in its prompt. The others take the trigger text as their focus.

| Lens | Pick it when | Lens file |
| --- | --- | --- |
| **Generalist staff engineer** | Always. Reviews the whole diff with no assigned focus, including whatever the other lenses don't cover. | |
| **Correctness and edge cases** | Any non-trivial logic: branching, null/empty/boundary handling, state transitions, data flow between layers. | |
| **Failure modes and resilience** | Network or third-party calls, error handling, retries, timeouts, caching, fallbacks, anything that can partially fail. | |
| **Deploy safety and contracts** | Route add/remove/rename, loader or action JSON shape changes, GraphQL query or fragment edits, generated types, shared exported symbols, API payload changes. | |
| **Shared-symbol callsite sweep** | A component prop, function signature, exported type, or render-prop shape changed. | `lenses/callsite-sweep.md` |
| **Security and privacy** | Auth, secrets, PII, request/header capture, error reporting scope, user input reaching a query or a URL, third-party pixels. | |
| **Performance and scale** | Loops over network calls, per-request or per-session caching, fan-out, large payloads, list rendering, query patterns. | |
| **Test quality** | Tests added or changed, or production code changed that existing tests cover. | `lenses/test-quality.md` |
| **Intent and scope conformance** | There is a spec, PR body, or commit description to check the diff against. | `lenses/intent-conformance.md` |
| **Simplification and altitude** | Reasonable on most diffs: reuse of existing helpers, duplication, wrong layer, dead code, over-abstraction. | |
| **Domain conventions** | The diff touches a domain with its own authoring doc (UI/design, analytics, experiments, error capture, money math). Pick it once per domain doc the diff touches. | the domain doc |
| **Related work** | Step 3's lookup found pages or issues. Always pick it then. | `lenses/related-work.md` |
| **Docs and prose** | The diff is mostly documentation, ADRs, or specs. Review framing, sequencing, and evidence quality. For a `proposed` ADR that defers scoping to follow-up specs, stay at proposal granularity. | |

Tell the user which lenses you picked, in one line, before dispatching.

### 5. Dispatch all lenses at once

- Use the `Agent` tool, subagent type `general-purpose` (or a dedicated code-review agent if one is configured).
- **Issue every lens agent in a single message so they run concurrently.**
- Each lens prompt holds:
  - The absolute path of `lens-prompt.md`, to read first. It carries the steps, the evidence bar and the return format.
  - The lens name and its focus: the trigger text, plus the absolute path of its lens file from the catalog, if it has one.
  - The resolved range and the revision ids from step 2.
  - The scratch-file path from step 3.
  - The `REVIEW.md` path, if one exists.
  - For a re-review, or a `stale-base` or `edited` commit from step 1: the reviewed commit, the delta to read, and the earlier findings to check.
- While the subagents run, wait for their reports; the diff stays theirs.

### 6. Cross-examine the findings

Run one round of cross-examination. Each lens examines findings that other lenses raised. Skip this step only if no lens returned a finding above `nit`.

**Route.** The top-level agent does this from the returned reports, without reading the diff:

1. Collapse findings that several lenses raised about the same defect into one entry, and number every entry (`F1`, `F2`, ...). Record which lenses raised each one.
2. Leave `nit` findings out of the round.
3. Assign each remaining finding to an examiner lens that did not raise it. Pick the lens whose question is most likely to break the finding's premise. For example, send a correctness finding to the failure-modes or generalist lens, and send a performance finding to the correctness lens. Assign each `blocker` and `major` to two examiners. Assign each `minor` to one.
4. Spread the work so no lens examines far more than the others.

**Dispatch.** Send each lens its batch in a single message so they run concurrently. Continue each lens agent with `SendMessage`, because it has already read the diff. If a lens agent cannot be continued, start a fresh `general-purpose` agent with that lens's step 5 prompt plus the batch. The examiner prompt holds:

- The absolute path of `cross-examine.md`, to read first. It carries the refutation steps and the return format (Verdicts, New findings).
- Each finding in the batch, verbatim, with its ID, the lenses that raised it, and its confidence note.

**Apply the verdicts.**

- `upheld` by every examiner: keep the finding at its severity.
- `refuted` by every examiner, with cited code: drop it. A refutation based only on inference does not drop a finding whose original lens cites code it read. Turn that pair into a question for the author.
- `downgraded`: use the lowest severity that an examiner supported with cited code.
- Two examiners disagree: keep the finding at the lower severity, mark it `contested` in the report, and state each examiner's reason in one line.
- New findings from examiners go to step 7 without another round. Mark each one "raised in cross-examination of F<n>".

Do not run a second round. If a new finding is a `blocker`, say in the report that it was not cross-examined.

### 7. Merge the findings

- **Start from the cross-examined set.** Use the findings and severities that came out of step 6, not the raw lens reports.
- **Dedupe.** Several lenses will land on the same defect from different angles, and examiners' new findings can repeat each other. Merge them into one finding and keep the clearest statement of the failure. Note when a defect was found independently by more than one lens; that is a strong signal, not a duplicate to be halved.
- **Keep single-lens findings.** A finding only one lens saw is the entire point of the fan-out. Judge it on its evidence, not on its vote count.
- **Apply the bar again at merge time.** Drop findings with no demonstrable impact, lint-style observations, and conventions the project doesn't actually enforce. Prefer fewer, higher-signal findings over a long list.
- **Rank by severity, then by impact within severity.**
- Resolve disagreement between lenses explicitly rather than reporting both sides. If two lenses contradict each other on the same code, say which reading holds and why, or turn it into a question for the author. The exception is a finding that step 6 marked `contested`. Report it with both reasons.

### 8. Relay the report

Present a single merged review, not a pile of per-lens reports:

- Header: range reviewed, commit count, PR/MR link if any, lenses run, cross-examination tally (examined, upheld, downgraded, refuted, new), overall recommendation (`approve`, `approve with follow-ups`, or `changes required`).
- Findings grouped by severity, each tied to a revision id and `file:line`. Lead with blockers and caveats.
- No praise. Do not add positive callouts, even if a caller's instructions offer a praise label; leave that label unused.
- Questions section.
- Unresolved existing review threads that block approval.
- If nothing survived the merge, say so explicitly, and name the lenses that ran so "no findings" reads as coverage rather than silence.

Don't silently rewrite a subagent's finding into something it didn't say. Sharpening the wording is fine; changing the claim is not.

Then record the review: `python3 <this skill's folder>/ledger.py record <id>... --lenses <names> --verdict <recommendation>`, with every commit reviewed. Add `--report <path>` when the review was written to a file. An interrupted or partial review is not recorded.

## Notes

- The review is **always** delegated, and always to more than one subagent. Never produce the review inline, regardless of how small the diff looks.
- For *fix-it* output (apply changes, not just report them), use `/simplify` instead.
