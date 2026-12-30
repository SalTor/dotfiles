import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { contextOf, saidSince } from "../src/prctx/context.ts";
import { fetchPull } from "../src/prctx/github.ts";
import { render, summary } from "../src/prctx/render.ts";
import {
  parseRepo,
  parseTarget,
  resolveNumber,
  resolveRepo,
} from "../src/prctx/target.ts";
import { type Call, fakeProc } from "./fake-proc.ts";

const repo = { owner: "acme", name: "shop" };
const user = (login: string) => ({ __typename: "User", login });
const comment = (login: string, at: string, body = "text") => ({
  author: user(login),
  body,
  createdAt: at,
  url: `https://x/${at}`,
});
const thread = (id: string, over: object = {}) => ({
  id,
  isResolved: false,
  isOutdated: false,
  path: "a.ts",
  line: 3,
  originalLine: 3,
  comments: {
    totalCount: 1,
    nodes: [comment("ann", "2026-12-01T00:00:00Z", `ask ${id}`)],
  },
  ...over,
});
const page = (nodes: ReadonlyArray<unknown>, next: string | null = null) => ({
  totalCount: 9,
  pageInfo: { hasNextPage: next !== null, endCursor: next },
  nodes,
});
const run = (name: string, conclusion: string | null, status = "COMPLETED") => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  detailsUrl: null,
});
const commits = (contexts: unknown) => ({
  nodes: [{ commit: { statusCheckRollup: contexts ? { contexts } : null } }],
});
const pull = (over: object = {}) => ({
  number: 7,
  url: "https://github.com/acme/shop/pull/7",
  title: "Fix it",
  state: "OPEN",
  isDraft: false,
  author: user("sal"),
  baseRefName: "main",
  headRefName: "sal/fix",
  headRefOid: "abc123",
  createdAt: "2026-11-30T00:00:00Z",
  updatedAt: "2026-12-02T00:00:00Z",
  reviewDecision: null,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  additions: 1,
  deletions: 2,
  body: "why",
  files: { totalCount: 1, nodes: [{ path: "a.ts", additions: 1, deletions: 2 }] },
  reviews: { totalCount: 0, nodes: [] },
  comments: { totalCount: 0, nodes: [] },
  reviewThreads: page([]),
  commits: commits(null),
  ...over,
});
const reply = (pullRequest: unknown, viewer = "sal") =>
  JSON.stringify({ data: { viewer: { login: viewer }, repository: { pullRequest } } });
const asked = (call: Call, name: string) =>
  call.args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const shown = { full: false, all: false };

describe("which pull request", () => {
  it("reads a number, a URL, owner/repo#n and a branch", () => {
    assert.deepStrictEqual(parseTarget("12"), { kind: "number", number: 12 });
    assert.deepStrictEqual(parseTarget("#12"), { kind: "number", number: 12 });
    for (const word of [
      "acme/shop#12",
      "https://github.com/acme/shop/pull/12",
      "https://github.com/acme/shop/pull/12/files?w=1",
    ])
      assert.deepStrictEqual(parseTarget(word), { kind: "number", number: 12, repo });
    assert.deepStrictEqual(parseTarget("sal/fix-12"), {
      kind: "branch",
      branch: "sal/fix-12",
    });
    assert.deepStrictEqual(parseTarget(undefined), { kind: "here" });
  });

  it("reads a repo from every remote form, and nothing else", () => {
    for (const text of [
      "acme/shop",
      "git@github.com:acme/shop.git",
      "ssh://git@github.com/acme/shop.git",
      "https://github.com/acme/shop",
    ])
      assert.deepStrictEqual(parseRepo(text), repo, text);
    assert.isUndefined(parseRepo("git@gitlab.com:acme/shop.git"));
    assert.isUndefined(parseRepo("shop"));
  });

  it.effect("a GitLab origin is refused by name", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolveRepo(undefined));
      assert.match(error.message, /not GitHub \(for GitLab use glab\)/);
    }).pipe(
      Effect.provide(fakeProc(() => "origin git@gitlab.com:acme/shop.git\n")),
    ),
  );

  it.effect("this checkout: the first of its branches that has one, the open one first", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* resolveNumber({ kind: "here" }, repo), 5);
    }).pipe(
      Effect.provide(
        fakeProc((call) => {
          if (call.command === "jj") return "scratch\nsal/fix\nsal/fix\n";
          const nodes =
            asked(call, "branch") === "sal/fix"
              ? [
                  { number: 9, state: "CLOSED" },
                  { number: 5, state: "OPEN" },
                ]
              : [];
          return JSON.stringify({ data: { repository: { pullRequests: { nodes } } } });
        }),
      ),
    ),
  );
});

describe("reading it", () => {
  it.effect("follows every page of threads and checks", () => {
    const calls: Call[] = [];
    return Effect.gen(function* () {
      const got = yield* fetchPull(repo, 7);
      assert.deepStrictEqual(got.threads.map((entry) => entry.id), ["t1", "t2", "t3"]);
      assert.strictEqual(got.checks.length, 2);
      assert.isFalse(calls.some((call) => call.args.join(" ").includes("mutation")));
    }).pipe(
      Effect.provide(
        fakeProc((call) => {
          if (asked(call, "threads") === "T1")
            return reply({ reviewThreads: page([thread("t2")], "T2") });
          if (asked(call, "threads") === "T2")
            return reply({ reviewThreads: page([thread("t3")]) });
          if (asked(call, "checks") === "C1")
            return reply({ commits: commits(page([run("late", "FAILURE")])) });
          return reply(
            pull({
              reviewThreads: page([thread("t1")], "T1"),
              commits: commits(page([run("early", "SUCCESS")], "C1")),
            }),
          );
        }, calls),
      ),
    );
  });

  it.effect("says so when there is none, and when the reply is not the shape", () =>
    Effect.gen(function* () {
      const none = yield* Effect.flip(fetchPull(repo, 1));
      assert.strictEqual(none.message, "no pull request for acme/shop#1");
      const odd = yield* Effect.flip(fetchPull(repo, 2));
      assert.strictEqual(odd._tag, "UnexpectedReply");
    }).pipe(
      Effect.provide(
        fakeProc((call) =>
          asked(call, "number") === "1"
            ? { code: 1, stderr: "gh: Could not resolve to a PullRequest with the number of 1." }
            : reply({ number: "seven" }),
        ),
      ),
    ),
  );

  it.effect("tries again on a 502, and not on a refused query", () => {
    const calls: Call[] = [];
    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(fetchPull(repo, 7));
      yield* TestClock.adjust("5 seconds");
      assert.strictEqual((yield* Fiber.join(fiber)).pull.number, 7);
      assert.strictEqual(calls.length, 2);
      const refused = yield* Effect.flip(fetchPull(repo, 8));
      assert.strictEqual(refused._tag, "CommandFailed");
      assert.strictEqual(calls.length, 3);
    }).pipe(
      Effect.provide(
        fakeProc((call) => {
          if (asked(call, "number") === "8") return { code: 1, stderr: "HTTP 401" };
          return calls.length === 1 ? { code: 1, stderr: "gh: HTTP 502" } : reply(pull());
        }, calls),
      ),
    );
  });
});

const read = (over: object, viewer = "sal") =>
  fetchPull(repo, 7).pipe(
    Effect.map((fetched) => contextOf(repo, fetched)),
    Effect.provide(fakeProc(() => reply(pull(over), viewer))),
  );

describe("what it says", () => {
  it.effect("a check result it does not know counts as failing, not as passed", () =>
    Effect.gen(function* () {
      const { checks } = yield* read({
        commits: commits(
          page([
            run("a", "SUCCESS"),
            run("b", "SKIPPED"),
            run("c", "TIMED_OUT"),
            run("d", null, "IN_PROGRESS"),
            run("e", "SOMETHING_NEW"),
            { __typename: "StatusContext", context: "f", state: "PENDING", targetUrl: null },
          ]),
        ),
      });
      assert.deepStrictEqual(checks.failing.map((check) => check.name), ["c", "e"]);
      assert.deepStrictEqual(checks.pending.map((check) => check.name), ["d", "f"]);
      assert.deepStrictEqual([checks.passed, checks.skipped], [1, 1]);
    }),
  );

  it.effect("resolved threads are counted, and shown with --all", () =>
    Effect.gen(function* () {
      const pr = yield* read({
        reviewThreads: page([
          thread("open", { line: null, originalLine: 8, isOutdated: true }),
          thread("done", { isResolved: true }),
        ]),
      });
      const text = render(pr, shown);
      assert.include(text, "## Threads: 1 unresolved, 1 resolved");
      assert.include(text, "a.ts (was line 8)  outdated");
      assert.include(text, "ask open");
      assert.notInclude(text, "ask done");
      assert.include(render(pr, { ...shown, all: true }), "ask done");
    }),
  );

  it.effect("a summary has the checks that need a look and the thread counts, and no text", () =>
    Effect.gen(function* () {
      const pr = yield* read({
        isDraft: true,
        commits: commits(page([run("lint", "FAILURE"), run("unit", "SUCCESS")])),
        reviewThreads: page([thread("open"), thread("done", { isResolved: true })]),
      });
      const text = summary(pr);
      for (const part of [
        "acme/shop#7  Fix it",
        "open, draft",
        "1 failing, 0 pending, 1 passed",
        "  FAILURE  lint",
        "threads  1 unresolved, 1 resolved",
      ])
        assert.include(text, part);
      assert.notInclude(text, "ask open");
      assert.notInclude(text, "why");
    }),
  );

  it.effect("what is cut or left out is said", () =>
    Effect.gen(function* () {
      const pr = yield* read({
        body: "x".repeat(1300),
        comments: { totalCount: 60, nodes: [comment("ann", "2026-12-01T00:00:00Z")] },
      });
      const text = render(pr, shown);
      assert.include(text, "[cut: 100 more characters, --full shows them]");
      assert.include(text, "(59 older comments not shown)");
      assert.include(render(pr, { ...shown, full: true }), "x".repeat(1300));
    }),
  );

  it.effect("a reviewer sees their last review and whether the head moved; --since keeps what is newer", () =>
    Effect.gen(function* () {
      const review = (at: string | null, oid: string) => ({
        author: user("rev"),
        state: "COMMENTED",
        submittedAt: at,
        body: "look",
        url: "u",
        commit: { oid },
      });
      const pr = yield* read(
        {
          reviews: {
            totalCount: 3,
            nodes: [
              review("2026-12-01T00:00:00Z", "old"),
              review("2026-12-03T00:00:00Z", "newer"),
              review(null, "unsent"),
            ],
          },
          comments: {
            totalCount: 2,
            nodes: [
              comment("ann", "2026-12-02T00:00:00Z", "before"),
              comment("ann", "2026-12-04T00:00:00Z", "after"),
            ],
          },
          reviewThreads: page([thread("early")]),
        },
        "rev",
      );
      assert.strictEqual(pr.role, "reviewer");
      assert.strictEqual(pr.yourLastReview?.commit, "newer");
      assert.include(render(pr, shown), "at newer, the head has moved since");
      const since = saidSince(pr, Date.parse(pr.yourLastReview!.at));
      assert.deepStrictEqual(since.comments.map((entry) => entry.body), ["after"]);
      assert.strictEqual(since.threads.length, 0);
    }),
  );
});
