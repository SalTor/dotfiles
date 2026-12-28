import { Console, Data, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { main } from "../main.ts";
import { type PrContext, contextOf, saidSince } from "./context.ts";
import { fetchPull } from "./github.ts";
import { render } from "./render.ts";
import { parseTarget, resolveNumber, resolveRepo } from "./target.ts";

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

const prctx = Command.make(
  "prctx",
  {
    pr: Argument.String("pr").pipe(
      Argument.withDescription(
        "a number, URL, owner/repo#n or branch; left out, the pull request of this checkout",
      ),
      Argument.optional,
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
    const target = parseTarget(Option.getOrUndefined(options.pr));
    const repo =
      target.kind === "number" && target.repo
        ? target.repo
        : yield* resolveRepo(Option.getOrUndefined(options.repo));
    const number = yield* resolveNumber(target, repo);
    const whole = contextOf(repo, yield* fetchPull(repo, number));
    const pr = Option.isSome(options.since)
      ? saidSince(whole, yield* sinceOf(whole, options.since.value))
      : whole;
    yield* Console.log(
      options.json ? JSON.stringify(pr, null, 2) : render(pr, options),
    );
  }),
).pipe(
  Command.withDescription(
    "One GitHub pull request in one read: state, checks, unresolved threads, reviews, comments, description, files. Read-only.",
  ),
  Command.withExamples([
    { command: "prctx", description: "The pull request of this checkout" },
    { command: "prctx 2993 --since review", description: "What was said since your last review" },
    {
      command: "prctx 2993 --json | jq '.checks.failing'",
      description: "One part of it, for a script",
    },
  ]),
);

main("prctx", Command.run(prctx, { version: "1.0.0" }));
