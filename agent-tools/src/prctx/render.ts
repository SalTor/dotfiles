// A PrContext as text for an agent to read. What is cut or left out is always said.
import type { PrContext, Said, ThreadView } from "./context.ts";

export interface RenderOptions {
  /** every body whole */
  readonly full: boolean;
  /** resolved threads too */
  readonly all: boolean;
}

const LIMIT = 1200;

const plural = (count: number, word: string): string =>
  `${count} ${word}${count === 1 ? "" : "s"}`;

const indent = (text: string, by: string): string =>
  text
    .split("\n")
    .map((line) => (line ? by + line : line))
    .join("\n");

const body = (text: string, by: string, full: boolean): string => {
  const whole = text.replace(/\r/g, "").trim();
  if (full || whole.length <= LIMIT) return indent(whole, by);
  return `${indent(whole.slice(0, LIMIT).trimEnd(), by)}\n${by}[cut: ${whole.length - LIMIT} more characters, --full shows them]`;
};

/** where it stands, without what was said: its state, checks and thread counts */
export const summary = (pr: PrContext): string => {
  const open = pr.threads.filter((thread) => !thread.resolved).length;
  return [
    ...standing(pr),
    `threads  ${open} unresolved, ${pr.threads.length - open} resolved`,
  ].join("\n");
};

const standing = (pr: PrContext): ReadonlyArray<string> => {
  const { failing, pending, passed, skipped } = pr.checks;
  return [
    `${pr.repo}#${pr.number}  ${pr.title}`,
    pr.url,
    `state    ${pr.state.toLowerCase()}${pr.draft ? ", draft" : ""} · ${pr.head} → ${pr.base} · head ${pr.headSha} · updated ${pr.updatedAt}`,
    `author   @${pr.author.login} · you are the ${pr.role} (@${pr.you})`,
    `size     ${plural(pr.files.length + pr.notShown.files, "file")}, +${pr.additions} -${pr.deletions}`,
    `merge    review ${pr.reviewDecision ?? "none required"} · ${pr.mergeable} · ${pr.mergeState}${pr.mergeable === "UNKNOWN" && pr.state === "OPEN" ? " (GitHub is still working it out: ask again)" : ""}`,
    `checks   ${failing.length} failing, ${pending.length} pending, ${passed} passed, ${skipped} skipped`,
    ...[...failing, ...pending].map((check) =>
      `  ${check.result}  ${check.name}  ${check.url ?? ""}`.trimEnd(),
    ),
  ];
};

export const render = (pr: PrContext, options: RenderOptions): string => {
  const who = (entry: Said) =>
    `@${entry.by.login}${entry.by.login === pr.you ? " (you)" : entry.by.bot ? " (bot)" : ""} ${entry.at}`;
  const out: string[] = [...standing(pr)];

  if (pr.role === "reviewer")
    out.push(
      pr.yourLastReview
        ? `you last reviewed ${pr.yourLastReview.at} (${pr.yourLastReview.state}) at ${pr.yourLastReview.commit ?? "an unknown commit"}${pr.yourLastReview.commit === pr.headSha ? ", still the head" : ", the head has moved since"}`
        : "you have not reviewed this",
    );

  const open = pr.threads.filter((thread) => !thread.resolved);
  const resolved = pr.threads.length - open.length;
  const thread = (entry: ThreadView) => {
    const place =
      entry.line !== null
        ? `${entry.path}:${entry.line}`
        : `${entry.path} (was line ${entry.originalLine ?? "?"})`;
    out.push(
      "",
      `${place}${entry.outdated ? "  outdated" : ""}${entry.resolved ? "  resolved" : ""}  ${entry.comments[0]?.url ?? ""}`,
    );
    for (const comment of entry.comments)
      out.push(`  ${who(comment)}`, body(comment.body, "    ", options.full));
    if (entry.commentsNotShown > 0)
      out.push(`  [${entry.commentsNotShown} later comments not shown]`);
  };
  out.push("", `## Threads: ${open.length} unresolved, ${resolved} resolved`);
  open.forEach(thread);
  if (options.all) pr.threads.filter((entry) => entry.resolved).forEach(thread);
  else if (resolved > 0) out.push("", "[--all shows the resolved ones]");

  const older = (count: number, what: string) =>
    count > 0 ? ` (${plural(count, `older ${what}`)} not shown)` : "";
  out.push(
    "",
    `## Reviews: ${pr.reviews.length}${older(pr.notShown.reviews, "review")}`,
  );
  // a reply in a thread is also a COMMENTED review with no text of its own
  const bare = (review: (typeof pr.reviews)[number]) =>
    review.state === "COMMENTED" && !review.body.trim();
  for (const review of pr.reviews) {
    if (bare(review)) continue;
    out.push(
      `${review.state}  ${who(review)}  on ${review.commit?.slice(0, 12) ?? "?"}`,
    );
    if (review.body.trim()) out.push(body(review.body, "    ", options.full));
  }
  const replies = pr.reviews.filter(bare).length;
  if (replies > 0)
    out.push(`[${replies} with no text: replies in the threads above]`);

  out.push(
    "",
    `## Comments: ${pr.comments.length}${older(pr.notShown.comments, "comment")}`,
  );
  for (const comment of pr.comments)
    out.push(
      `${who(comment)}  ${comment.url}`,
      body(comment.body, "    ", options.full),
    );

  out.push("", "## Description", body(pr.body, "", options.full) || "(empty)");
  out.push("", "## Files");
  for (const file of pr.files)
    out.push(`${file.path}  +${file.additions} -${file.deletions}`);
  if (pr.notShown.files > 0)
    out.push(`[${plural(pr.notShown.files, "more file")} not shown]`);
  return out.join("\n");
};
