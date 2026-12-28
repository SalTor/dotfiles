// GitHub's reply, read with one query and decoded where it enters. Queries only: this file must
// never hold a mutation.
import { Data, Effect, Schedule, Schema } from "effect";
import { CommandFailed, output } from "../proc.ts";

/** gh answered, but not with what the query asks for */
export class UnexpectedReply extends Data.TaggedError("UnexpectedReply")<{
  readonly why: string;
}> {
  override get message(): string {
    return `GitHub's reply was not the expected shape: ${this.why}`;
  }
}

/** there is no such pull request */
export class NoPullRequest extends Data.TaggedError("NoPullRequest")<{
  readonly what: string;
}> {
  override get message(): string {
    return `no pull request for ${this.what}`;
  }
}

const Author = Schema.NullOr(
  Schema.Struct({ __typename: Schema.String, login: Schema.String }),
);

const Page = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});

const listOf = <S extends Schema.Constraint>(node: S) =>
  Schema.Struct({ totalCount: Schema.Int, nodes: Schema.Array(node) });

const pageOf = <S extends Schema.Constraint>(node: S) =>
  Schema.Struct({
    totalCount: Schema.Int,
    pageInfo: Page,
    nodes: Schema.Array(node),
  });

const Comment = Schema.Struct({
  author: Author,
  body: Schema.String,
  createdAt: Schema.String,
  url: Schema.String,
});

const Thread = Schema.Struct({
  id: Schema.String,
  isResolved: Schema.Boolean,
  isOutdated: Schema.Boolean,
  path: Schema.String,
  line: Schema.NullOr(Schema.Int),
  originalLine: Schema.NullOr(Schema.Int),
  comments: listOf(Comment),
});

const Check = Schema.Union([
  Schema.Struct({
    __typename: Schema.Literal("CheckRun"),
    name: Schema.String,
    status: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
    detailsUrl: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    __typename: Schema.Literal("StatusContext"),
    context: Schema.String,
    state: Schema.String,
    targetUrl: Schema.NullOr(Schema.String),
  }),
]);

const Commits = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      commit: Schema.Struct({
        statusCheckRollup: Schema.NullOr(
          Schema.Struct({ contexts: pageOf(Check) }),
        ),
      }),
    }),
  ),
});

const Pull = Schema.Struct({
  number: Schema.Int,
  url: Schema.String,
  title: Schema.String,
  state: Schema.String,
  isDraft: Schema.Boolean,
  author: Author,
  baseRefName: Schema.String,
  headRefName: Schema.String,
  headRefOid: Schema.String,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  reviewDecision: Schema.NullOr(Schema.String),
  mergeable: Schema.String,
  mergeStateStatus: Schema.String,
  additions: Schema.Int,
  deletions: Schema.Int,
  body: Schema.String,
  files: Schema.NullOr(
    listOf(
      Schema.Struct({
        path: Schema.String,
        additions: Schema.Int,
        deletions: Schema.Int,
      }),
    ),
  ),
  reviews: listOf(
    Schema.Struct({
      author: Author,
      state: Schema.String,
      submittedAt: Schema.NullOr(Schema.String),
      body: Schema.String,
      url: Schema.String,
      commit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
    }),
  ),
  comments: listOf(Comment),
  reviewThreads: pageOf(Thread),
  commits: Commits,
});

export type Pull = typeof Pull.Type;
export type Thread = typeof Thread.Type;
export type Check = typeof Check.Type;

const THREADS = `totalCount pageInfo { hasNextPage endCursor } nodes {
  id isResolved isOutdated path line originalLine
  comments(first: 100) { totalCount nodes { author { __typename login } body createdAt url } } }`;

const CHECKS = `commits(last: 1) { nodes { commit { statusCheckRollup {
  contexts(first: 100, after: $checks) { totalCount pageInfo { hasNextPage endCursor } nodes {
    __typename
    ... on CheckRun { name status conclusion detailsUrl }
    ... on StatusContext { context state targetUrl } } } } } } }`;

const PULL = `query($owner: String!, $repo: String!, $number: Int!, $checks: String) {
  viewer { login }
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    number url title state isDraft author { __typename login }
    baseRefName headRefName headRefOid createdAt updatedAt
    reviewDecision mergeable mergeStateStatus additions deletions body
    files(first: 100) { totalCount nodes { path additions deletions } }
    reviews(last: 50) { totalCount nodes {
      author { __typename login } state submittedAt body url commit { oid } } }
    comments(last: 50) { totalCount nodes { author { __typename login } body createdAt url } }
    reviewThreads(first: 100) { ${THREADS} }
    ${CHECKS} } } }`;

const MORE_THREADS = `query($owner: String!, $repo: String!, $number: Int!, $threads: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    reviewThreads(first: 100, after: $threads) { ${THREADS} } } } }`;

const MORE_CHECKS = `query($owner: String!, $repo: String!, $number: Int!, $checks: String) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) { ${CHECKS} } } }`;

const BY_BRANCH = `query($owner: String!, $repo: String!, $branch: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(headRefName: $branch, first: 20, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { number state } } } }`;

const underPull = <S extends Schema.Constraint>(pull: S) =>
  Schema.Struct({
    data: Schema.Struct({
      repository: Schema.Struct({ pullRequest: Schema.NullOr(pull) }),
    }),
  });

const PullReply = Schema.Struct({
  data: Schema.Struct({
    viewer: Schema.Struct({ login: Schema.String }),
    repository: Schema.Struct({ pullRequest: Schema.NullOr(Pull) }),
  }),
});
const ThreadsReply = underPull(Schema.Struct({ reviewThreads: pageOf(Thread) }));
const ChecksReply = underPull(Schema.Struct({ commits: Commits }));
const BranchReply = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      pullRequests: Schema.Struct({
        nodes: Schema.Array(
          Schema.Struct({ number: Schema.Int, state: Schema.String }),
        ),
      }),
    }),
  }),
});

export interface Repo {
  readonly owner: string;
  readonly name: string;
}

/** GitHub's own trouble, worth another try; a refused query is not */
const passing = (error: unknown): boolean =>
  error instanceof CommandFailed && /HTTP 50[234]|timeout/i.test(error.said);

const query = Effect.fn("github.query")(function* <
  S extends Schema.ConstraintDecoder<unknown>,
>(
  reply: S,
  text: string,
  repo: Repo,
  variables: Readonly<Record<string, string | number | null>>,
) {
  const args = ["api", "graphql", "-f", `query=${text}`];
  for (const [name, value] of Object.entries({
    owner: repo.owner,
    repo: repo.name,
    ...variables,
  }))
    // -F turns 12 into a number, but it also reads "@file"; text goes through -f
    if (value !== null)
      args.push(typeof value === "number" ? "-F" : "-f", `${name}=${value}`);
  const said = yield* output("gh", args).pipe(
    Effect.retry({
      while: passing,
      times: 2,
      schedule: Schedule.exponential("500 millis"),
    }),
  );
  return yield* Effect.try({
    try: () => JSON.parse(said) as unknown,
    catch: () => new UnexpectedReply({ why: said.slice(0, 200) }),
  }).pipe(
    Effect.flatMap((json) =>
      Effect.mapError(
        Schema.decodeUnknownEffect(reply)(json),
        (error) => new UnexpectedReply({ why: String(error) }),
      ),
    ),
  );
});

/** the pull request of a branch: the open one, else the one updated last */
export const numberOfBranch = Effect.fn("github.numberOfBranch")(function* (
  repo: Repo,
  branch: string,
) {
  const { data } = yield* query(BranchReply, BY_BRANCH, repo, { branch });
  const found = data.repository.pullRequests.nodes;
  const pick = found.find((pull) => pull.state === "OPEN") ?? found[0];
  if (!pick)
    return yield* new NoPullRequest({
      what: `branch ${branch} in ${repo.owner}/${repo.name}`,
    });
  return pick.number;
});

export interface Fetched {
  readonly viewer: string;
  readonly pull: Pull;
  /** every thread and check, all pages */
  readonly threads: ReadonlyArray<Thread>;
  readonly checks: ReadonlyArray<Check>;
}

const contexts = (commits: typeof Commits.Type) =>
  commits.nodes[0]?.commit.statusCheckRollup?.contexts;

export const fetchPull = Effect.fn("github.fetchPull")(function* (
  repo: Repo,
  number: number,
) {
  const missing = new NoPullRequest({
    what: `${repo.owner}/${repo.name}#${number}`,
  });
  const { data } = yield* query(PullReply, PULL, repo, { number }).pipe(
    Effect.catchTag("CommandFailed", (error) =>
      Effect.fail(
        /Could not resolve to a PullRequest/.test(error.said) ? missing : error,
      ),
    ),
  );
  const pull = data.repository.pullRequest;
  if (!pull) return yield* missing;

  const threads = [...pull.reviewThreads.nodes];
  let page = pull.reviewThreads.pageInfo;
  while (page.hasNextPage) {
    const more = yield* query(ThreadsReply, MORE_THREADS, repo, {
      number,
      threads: page.endCursor,
    });
    const next = more.data.repository.pullRequest?.reviewThreads;
    if (!next) break;
    threads.push(...next.nodes);
    page = next.pageInfo;
  }

  const first = contexts(pull.commits);
  const checks = [...(first?.nodes ?? [])];
  let rest = first?.pageInfo;
  while (rest?.hasNextPage) {
    const more = yield* query(ChecksReply, MORE_CHECKS, repo, {
      number,
      checks: rest.endCursor,
    });
    const next = more.data.repository.pullRequest
      ? contexts(more.data.repository.pullRequest.commits)
      : undefined;
    if (!next) break;
    checks.push(...next.nodes);
    rest = next.pageInfo;
  }
  const fetched: Fetched = { viewer: data.viewer.login, pull, threads, checks };
  return fetched;
});
