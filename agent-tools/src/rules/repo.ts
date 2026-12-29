// Rules that ask jj, gh and the review ledger. Loaded only for a command they may stop: running
// programs costs a few hundred ms of imports that every other call would pay.
import { NodeServices } from "@effect/platform-node";
import { type Duration, Effect, FileSystem, Layer } from "effect";
import { Proc, type RunOptions } from "../proc.ts";
import { isAbandon, opening } from "./commands.ts";
import { type Simple, UNKNOWN, jjArgs, place, positionals } from "./shell.ts";
import { type Verdict, block } from "./verdict.ts";

/** a program's stdout; undefined when it fails, is missing or takes too long, and the rule then
 * lets the call through */
const said = Effect.fn("repo.said")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options: Required<RunOptions> & { readonly wait?: Duration.Input },
) {
  if ([options.cwd, ...args].some((text) => text.includes(UNKNOWN)))
    return undefined;
  const proc = yield* Proc;
  return yield* proc.run(command, args, { cwd: options.cwd }).pipe(
    Effect.map((ran) => (ran.code === 0 ? ran.stdout : undefined)),
    Effect.timeoutOrElse({
      duration: options.wait ?? "20 seconds",
      orElse: () => Effect.succeed(undefined),
    }),
    Effect.orElseSucceed(() => undefined),
  );
});

/** jj abandon of a commit that a bookmark is on, or on a descendant of */
const abandon = Effect.fn("repo.abandon")(function* (
  { args, here }: Simple,
  home: string,
) {
  const { repo, rest } = jjArgs(args);
  const cwd = repo === undefined ? here : place(repo, here, home);
  if (cwd === null) return undefined;
  const revs = positionals(rest.slice(1));
  const target = revs.length ? revs.map((rev) => `(${rev})`).join(" | ") : "@";
  const log = ["--no-graph", "--ignore-working-copy"];
  const found = (yield* said(
    "jj",
    [
      "log",
      ...log,
      "-r",
      `descendants(${target}) & (bookmarks() | remote_bookmarks())`,
      "-T",
      'change_id.short() ++ " " ++ bookmarks ++ "\\n"',
    ],
    { cwd },
  ))?.trim();
  if (!found) return undefined;
  const op = yield* said(
    "jj",
    ["op", "log", ...log, "-n", "1", "-T", "id.short()"],
    { cwd },
  );
  return block(
    "jj abandon refused: these bookmarked commits are the target or descend from it:\n  " +
      found.split("\n").join("\n  ") +
      "\nAbandon only a commit you created this session with nothing bookmarked above it. " +
      `Current op: ${op?.trim() || "?"}.`,
  );
});

const HEAD_FLAGS = ["--head", "-H", "--source-branch", "-s"];

/** opening a PR while a commit it carries is new or edited in the review ledger */
const prGate = Effect.fn("repo.prGate")(function* (
  { args, here }: Simple,
  what: string,
  whole: string,
  home: string,
) {
  if (here === null || whole.includes("Not reviewed before opening."))
    return undefined;
  const files = yield* FileSystem.FileSystem;
  const ledger = `${home}/dotfiles/.agents/skills/review/ledger.py`;
  if (!(yield* files.exists(ledger).pipe(Effect.orElseSucceed(() => false))))
    return undefined;
  const cwd = here;
  if ((yield* said("jj", ["workspace", "root"], { cwd })) === undefined)
    return undefined;

  let head = "@";
  for (const flag of HEAD_FLAGS) {
    const at = args.indexOf(flag);
    if (at >= 0) head = args[at + 1] ?? head;
  }
  if (what === "gh pr ready") {
    const number = positionals(args.slice(2)).slice(0, 1);
    const branch = (yield* said(
      "gh",
      ["pr", "view", ...number, "--json", "headRefName", "-q", ".headRefName"],
      { cwd, wait: "15 seconds" },
    ))?.trim();
    const here = branch
      ? yield* said("jj", ["log", "--no-graph", "-r", branch, "-T", "''"], { cwd })
      : undefined;
    if (branch && here !== undefined) head = branch;
  }
  const commits = yield* said(
    "jj",
    [
      "log",
      "--no-graph",
      "-r",
      `trunk()..(${head}) ~ empty()`,
      "-T",
      'commit_id ++ "\\n"',
    ],
    { cwd },
  );
  if (!commits?.trim()) return undefined;
  const checked = yield* said(
    "python3",
    [ledger, "check", ...commits.trim().split(/\s+/)],
    { cwd, wait: "60 seconds" },
  );
  const unreviewed = (checked ?? "")
    .split("\n")
    .filter((line) => /^\s*(new|edited)\s/.test(line));
  return unreviewed.length
    ? block(
        `${what} is gated on a review of the commits it carries (pr skill, step 3a). Not reviewed:\n  ` +
          unreviewed.join("\n  ") +
          "\nRun the review skill on them first. If the user said to skip the review, put " +
          '"Not reviewed before opening." in the PR body and retry.',
      )
    : undefined;
});

export const repoRules = Effect.fn("repo.rules")(
  function* (commands: ReadonlyArray<Simple>, whole: string, home: string) {
    for (const command of commands) {
      const what = opening(command);
      const verdict: Verdict | undefined = isAbandon(command)
        ? yield* abandon(command, home)
        : what
          ? yield* prGate(command, what, whole, home)
          : undefined;
      if (verdict) return verdict;
    }
    return undefined;
  },
  Effect.provide(Layer.provideMerge(Proc.layer, NodeServices.layer)),
);
