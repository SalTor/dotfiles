// A pull request as a reader needs it: who you are on it, what is unresolved, what CI says.
// Pure: GitHub's reply in, a PrContext out.
import type { Check, Fetched, Repo } from "./github.ts";

export interface Person {
  readonly login: string;
  readonly bot: boolean;
}

export interface Said {
  readonly by: Person;
  readonly at: string;
  readonly body: string;
  readonly url: string;
}

export interface ThreadView {
  readonly id: string;
  readonly path: string;
  /** null when the line is gone from the head; originalLine is where it was */
  readonly line: number | null;
  readonly originalLine: number | null;
  readonly resolved: boolean;
  readonly outdated: boolean;
  readonly comments: ReadonlyArray<Said>;
  readonly commentsNotShown: number;
}

export interface ReviewView extends Said {
  readonly state: string;
  readonly commit: string | null;
}

export interface CheckView {
  readonly name: string;
  readonly result: string;
  readonly url: string | null;
}

export interface PrContext {
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly title: string;
  readonly state: string;
  readonly draft: boolean;
  readonly author: Person;
  readonly you: string;
  readonly role: "author" | "reviewer";
  readonly base: string;
  readonly head: string;
  readonly headSha: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly reviewDecision: string | null;
  readonly mergeable: string;
  readonly mergeState: string;
  readonly additions: number;
  readonly deletions: number;
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly additions: number;
    readonly deletions: number;
  }>;
  readonly body: string;
  readonly checks: {
    readonly failing: ReadonlyArray<CheckView>;
    readonly pending: ReadonlyArray<CheckView>;
    readonly passed: number;
    readonly skipped: number;
  };
  readonly yourLastReview: ReviewView | null;
  readonly reviews: ReadonlyArray<ReviewView>;
  readonly threads: ReadonlyArray<ThreadView>;
  readonly comments: ReadonlyArray<Said>;
  /** older entries GitHub holds that this answer leaves out */
  readonly notShown: {
    readonly reviews: number;
    readonly comments: number;
    readonly files: number;
  };
}

const person = (
  author: { readonly __typename: string; readonly login: string } | null,
): Person =>
  author
    ? { login: author.login, bot: author.__typename === "Bot" }
    : { login: "ghost", bot: false };

const PASSED = new Set(["SUCCESS", "NEUTRAL"]);
const SKIPPED = new Set(["SKIPPED"]);
const PENDING = new Set(["PENDING", "EXPECTED"]);

/** failing is what is left, so a result GitHub adds later is shown, not hidden */
const checksOf = (checks: ReadonlyArray<Check>): PrContext["checks"] => {
  const failing: CheckView[] = [],
    pending: CheckView[] = [];
  let passed = 0,
    skipped = 0;
  for (const check of checks) {
    const run = check.__typename === "CheckRun";
    const result = run
      ? check.status === "COMPLETED"
        ? (check.conclusion ?? "UNKNOWN")
        : "PENDING"
      : check.state;
    if (PASSED.has(result)) passed++;
    else if (SKIPPED.has(result)) skipped++;
    else
      (PENDING.has(result) ? pending : failing).push({
        name: run ? check.name : check.context,
        result,
        url: run ? check.detailsUrl : check.targetUrl,
      });
  }
  return { failing, pending, passed, skipped };
};

export const contextOf = (repo: Repo, fetched: Fetched): PrContext => {
  const { pull, viewer } = fetched;
  const said = (entry: {
    readonly author: Parameters<typeof person>[0];
    readonly body: string;
    readonly createdAt: string;
    readonly url: string;
  }): Said => ({
    by: person(entry.author),
    at: entry.createdAt,
    body: entry.body,
    url: entry.url,
  });
  // a review not yet submitted is a draft only its author sees
  const reviews = pull.reviews.nodes.flatMap((review): ReviewView[] =>
    review.submittedAt === null
      ? []
      : [
          {
            ...said({ ...review, createdAt: review.submittedAt }),
            state: review.state,
            commit: review.commit?.oid ?? null,
          },
        ],
  );
  const author = person(pull.author);
  const files = pull.files?.nodes ?? [];
  return {
    repo: `${repo.owner}/${repo.name}`,
    number: pull.number,
    url: pull.url,
    title: pull.title,
    state: pull.state,
    draft: pull.isDraft,
    author,
    you: viewer,
    role: author.login === viewer ? "author" : "reviewer",
    base: pull.baseRefName,
    head: pull.headRefName,
    headSha: pull.headRefOid,
    createdAt: pull.createdAt,
    updatedAt: pull.updatedAt,
    reviewDecision: pull.reviewDecision,
    mergeable: pull.mergeable,
    mergeState: pull.mergeStateStatus,
    additions: pull.additions,
    deletions: pull.deletions,
    files,
    body: pull.body,
    checks: checksOf(fetched.checks),
    yourLastReview:
      reviews.filter((review) => review.by.login === viewer).at(-1) ?? null,
    reviews,
    threads: fetched.threads.map((thread) => ({
      id: thread.id,
      path: thread.path,
      line: thread.line,
      originalLine: thread.originalLine,
      resolved: thread.isResolved,
      outdated: thread.isOutdated,
      comments: thread.comments.nodes.map(said),
      commentsNotShown:
        thread.comments.totalCount - thread.comments.nodes.length,
    })),
    comments: pull.comments.nodes.map(said),
    notShown: {
      reviews: pull.reviews.totalCount - pull.reviews.nodes.length,
      comments: pull.comments.totalCount - pull.comments.nodes.length,
      files: (pull.files?.totalCount ?? 0) - files.length,
    },
  };
};

/** only what was said after `since`; a thread stays whole when its newest comment is after it */
export const saidSince = (pr: PrContext, since: number): PrContext => {
  const after = (entry: Said) => Date.parse(entry.at) > since;
  return {
    ...pr,
    reviews: pr.reviews.filter(after),
    comments: pr.comments.filter(after),
    threads: pr.threads.filter((thread) => thread.comments.some(after)),
  };
};
