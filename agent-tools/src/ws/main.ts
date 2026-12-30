import { homedir } from "node:os";
import { Console, Effect, Option, Path } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { main } from "../main.ts";
import { NO_PURPOSE } from "./ledger.ts";
import { Places, Refused } from "./places.ts";
import { type Step, ready } from "./ready.ts";
import { create, list, remove } from "./workspaces.ts";

const slug = Argument.String("slug").pipe(
  Argument.withDescription("kebab-case, like fix-cart-header"),
);
const repo = Flag.String("repo").pipe(
  Flag.withDescription("a checkout under ~/code, or dotfiles or wiki; left out, the repo this folder is in"),
  Flag.optional,
);
const owner = Flag.String("owner").pipe(
  Flag.withDescription("who is working in it, for the ledger"),
  Flag.withDefault("Sal (Claude session)"),
);

/** steps go to stderr: stdout is the path, or nothing for the plugin's hook */
const report = Effect.fn("ws.report")(function* (steps: ReadonlyArray<Step>) {
  for (const step of steps)
    yield* Console.error(`${step.ok ? "ok  " : "FAIL"} ${step.step}: ${step.said}`);
  const failed = steps.filter((step) => !step.ok);
  if (failed.length)
    return yield* new Refused({
      why: `the workspace exists, but ${failed.map((step) => step.step).join(" and ")} failed`,
    });
});

const add = Command.make(
  "new",
  {
    slug,
    for: Flag.String("for").pipe(
      Flag.withDescription("what it is for: the ledger row the next person reads (the wiki has no ledger)"),
    ),
    repo,
    base: Flag.String("base").pipe(
      Flag.withDescription(
        "the revision to start from; left out, trunk(), or for dotfiles the commit its checkout is on",
      ),
      Flag.optional,
    ),
    owner,
  },
  Effect.fn("ws.new")(function* (options) {
    const made = yield* create({
      slug: options.slug,
      repo: Option.getOrUndefined(options.repo),
      base: Option.getOrUndefined(options.base),
      purpose: options.for,
      owner: options.owner,
      cwd: process.cwd(),
    });
    yield* Console.error(`on   ${made.base}`);
    if (made.name === "wiki")
      yield* Console.error(
        "note not fetched; if main has moved: jj git fetch -R ~/wiki, then jj new main@origin in the workspace",
      );
    yield* Console.log(made.folder);
    yield* report(made.steps);
  }),
).pipe(
  Command.withDescription(
    "Make a jj workspace at ~/code/workspaces/<repo>/<slug> (the wiki's at ~/.wiki-workspaces/<slug>, only trusted), ready to work in: local config copied, folder trusted, dependencies installed, ledger row added. Prints its path. Does not fetch.",
  ),
  Command.withExamples([
    {
      command: 'ws new fix-cart-header --repo redwood --for "CT-12 cart header shows the wrong date"',
      description: "Off trunk",
    },
    {
      command: 'ws new cart-header-tests --base saltor/fix-cart-header --for "CT-12 tests, stacked"',
      description: "Stacked on a branch, from inside the repo",
    },
  ]),
);

const finish = Command.make(
  "ready",
  {
    path: Argument.String("path").pipe(Argument.withDescription("the workspace")),
    for: Flag.String("for").pipe(
      Flag.withDescription("what it is for"),
      Flag.withDefault(NO_PURPOSE),
    ),
    owner,
  },
  Effect.fn("ws.ready")(function* (options) {
    const path = yield* Path.Path;
    yield* report(
      yield* ready(path.resolve(options.path), {
        purpose: options.for,
        owner: options.owner,
      }),
    );
  }),
).pipe(
  Command.withDescription(
    "The setup half of `ws new`, for a workspace that exists. EnterWorktree's hook runs it. Safe to repeat.",
  ),
);

const rm = Command.make(
  "rm",
  {
    slug,
    repo,
    force: Flag.Boolean("force").pipe(
      Flag.withDescription("remove it with work or changed config in it"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("ws.rm")(function* (options) {
    const gone = yield* remove({
      slug: options.slug,
      repo: Option.getOrUndefined(options.repo),
      force: options.force,
      cwd: process.cwd(),
    });
    yield* Console.log(
      `${gone.name}/${options.slug}: ${[
        gone.forgot && "forgotten in jj",
        gone.trashed && "folder in the Trash",
        gone.dropped && "ledger row removed",
      ]
        .filter(Boolean)
        .join(", ")}`,
    );
  }),
).pipe(
  Command.withDescription(
    "Forget a workspace, move its folder to the Trash and drop its ledger row. Refuses while it holds changes, commits on no remote, or local config that was edited.",
  ),
);

const show = Command.make(
  "list",
  { repo },
  Effect.fn("ws.list")(function* (options) {
    for (const entry of yield* list(Option.getOrUndefined(options.repo)))
      yield* Console.log(
        `${entry.repo}/${entry.slug}  ${entry.opened || "-"}  ${entry.problem ? `[${entry.problem}] ` : ""}${entry.purpose}`.trimEnd(),
      );
  }),
).pipe(
  Command.withDescription(
    "Every workspace and what it is for, marking a ledger row with no folder and a folder with no row. One nobody gave a purpose shows its last commit.",
  ),
);

const ws = Command.make("ws").pipe(
  Command.withDescription("jj workspaces under ~/code/workspaces, and the wiki's"),
  Command.withSubcommands([add, finish, rm, show]),
);

main(
  "ws",
  Command.run(ws, { version: "1.0.0" }).pipe(
    Effect.provide(Places.at(homedir())),
  ),
);
