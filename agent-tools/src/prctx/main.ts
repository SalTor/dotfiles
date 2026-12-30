import { Console, Data, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { main } from "../main.ts";
import { type PrContext, contextOf, saidSince } from "./context.ts";
import { fetchPull } from "./github.ts";
import { render, summary } from "./render.ts";
import { type Target, parseTarget, resolveNumber, resolveRepo } from "./target.ts";

class BadSince extends Data.TaggedError("BadSince")<{ readonly why: string }> {
  override get message(): string {
    return this.why;
  }
}

const sinceOf = (pr: PrContext, word: string) => {
  if (word === "review")
    return pr.yourLastReview
      ? Effect.succeed(Date.parse(pr.yourLastReview.at))
      : Effect.fail(
          new BadSince({
            why: `--since review: @${pr.you} has not reviewed ${pr.repo}#${pr.number}; leave --since out`,
          }),
        );
  const at = Date.parse(word);
  return Number.isNaN(at)
    ? Effect.fail(
        new BadSince({
          why: `--since takes "review" or a date like 2026-12-28T14:00Z, not ${word}`,
        }),
      )
    : Effect.succeed(at);
};

/** some of the pull requests asked for could not be read; each was named where it belongs */
class SomeUnread extends Data.TaggedError("SomeUnread")<{
  readonly count: number;
  readonly of: number;
}> {
  override get message(): string {
    return `${this.count} of ${this.of} pull requests could not be read`;
  }
}

const prctx = Command.make(
  "prctx",
  {
    prs: Argument.String("pr").pipe(
      Argument.withDescription(
        "a number, URL, owner/repo#n or branch; left out, the pull request of this checkout. Several give a summary of each: state, checks, thread counts",
      ),
      Argument.variadic(),
    ),
    repo: Flag.String("repo").pipe(
      Flag.withDescription("owner/name; left out, GH_REPO or this checkout's origin"),
      Flag.optional,
    ),
    since: Flag.String("since").pipe(
      Flag.withDescription('only what was said after "review" (your last one) or a date'),
      Flag.optional,
    ),
    all: Flag.Boolean("all").pipe(
      Flag.withDescription("resolved threads too"),
      Flag.withDefault(false),
    ),
    full: Flag.Boolean("full").pipe(
      Flag.withDescription("do not cut long bodies"),
      Flag.withDefault(false),
    ),
    json: Flag.Boolean("json").pipe(
      Flag.withDescription("everything, resolved threads and whole bodies included, as JSON"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("prctx")(function* (options) {
    const read = Effect.fn("prctx.read")(function* (target: Target) {
      const repo =
        target.kind === "number" && target.repo
          ? target.repo
          : yield* resolveRepo(Option.getOrUndefined(options.repo));
      const number = yield* resolveNumber(target, repo);
      const whole = contextOf(repo, yield* fetchPull(repo, number));
      return Option.isSome(options.since)
        ? saidSince(whole, yield* sinceOf(whole, options.since.value))
        : whole;
    });
    if (options.prs.length < 2) {
      const pr = yield* read(parseTarget(options.prs[0]));
      return yield* Console.log(
        options.json ? JSON.stringify(pr, null, 2) : render(pr, options),
      );
    }

    // one that cannot be read must not hide the others
    const answers = yield* Effect.forEach(
      options.prs,
      (word) =>
        read(parseTarget(word)).pipe(
          Effect.match({
            onSuccess: (pr) => ({ pr }),
            onFailure: (error) => ({ asked: word, error: error.message }),
          }),
        ),
      { concurrency: 4 },
    );
    const whole = options.all || options.full || Option.isSome(options.since);
    yield* Console.log(
      options.json
        ? JSON.stringify(
            answers.map((answer) => ("pr" in answer ? answer.pr : answer)),
            null,
            2,
          )
        : answers
            .map((answer) =>
              "pr" in answer
                ? whole
                  ? render(answer.pr, options)
                  : summary(answer.pr)
                : `${answer.asked}  not read: ${answer.error}`,
            )
            .join("\n\n"),
    );
    const count = answers.filter((answer) => "error" in answer).length;
    if (count) return yield* new SomeUnread({ count, of: answers.length });
  }),
).pipe(
  Command.withDescription(
    "GitHub pull requests in one read: state, checks, unresolved threads, reviews, comments, description, files. Read-only.",
  ),
  Command.withExamples([
    { command: "prctx", description: "The pull request of this checkout" },
    { command: "prctx 2993 2975 3018", description: "Where each of several stands" },
    { command: "prctx 2993 --since review", description: "What was said since your last review" },
    {
      command: "prctx 2993 --json | jq '.checks.failing'",
      description: "One part of it, for a script",
    },
  ]),
);

main("prctx", Command.run(prctx, { version: "1.0.0" }));
