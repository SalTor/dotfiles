// ~/wiki is the person's own checkout: agents write in a workspace and publish. A write whose
// place cannot be known is let through.
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { type Simple, UNKNOWN, jjArgs, place, positionals } from "./shell.ts";
import { block } from "./verdict.ts";

const WHY =
  "~/wiki is the shared root; edit the wiki only in a workspace under ~/.wiki-workspaces/ " +
  "(or a Claude worktree of the vault) and publish with `friday publish`.";

const MUTATING_GIT = new Set(
  "commit checkout switch reset rebase merge cherry-pick stash pull add rm mv restore am revert".split(
    " ",
  ),
);
const MUTATING_JJ = new Set(
  "new commit ci describe desc squash split rebase abandon edit restore absorb duplicate revert backout resolve undo".split(
    " ",
  ),
);
const WRITERS = new Set("cp mv rm tee touch mkdir ln trash".split(" "));

const under = (path: string, folder: string): boolean =>
  path.startsWith(`${folder}/`);

/** the path with its links followed, or as it is when nothing is there */
const real = Effect.fn("wiki.real")(function* (path: string) {
  if (path.includes(UNKNOWN)) return path; // node throws on a NUL
  const files = yield* FileSystem.FileSystem;
  return yield* files.realPath(path).pipe(Effect.orElseSucceed(() => path));
});

/** in the root checkout, Claude's own worktrees of it aside */
const inRoot = Effect.fn("wiki.inRoot")(function* (path: string, home: string) {
  const [at, root, worktrees] = yield* Effect.all([
    real(path),
    real(join(home, "wiki")),
    real(join(home, "wiki", ".claude", "worktrees")),
  ]);
  return (at === root || under(at, root)) && !under(at, worktrees);
});

const inAnyCheckout = (path: string, home: string): boolean =>
  path === join(home, "wiki") ||
  under(path, join(home, "wiki")) ||
  under(path, join(home, ".wiki-workspaces"));

/** agenda.md and _unfiled/ exist only in the root, so the wiki's AGENTS.md has them edited there */
const rootOnly = (path: string, home: string): boolean =>
  path === join(home, "wiki", "agenda.md") ||
  under(path, join(home, "wiki", "_unfiled"));

export const wikiEdit = Effect.fn("wiki.edit")(function* (
  file: string,
  cwd: string,
  home: string,
) {
  const path = place(file, cwd, home);
  if (path === null || rootOnly(path, home)) return undefined;
  return (yield* inRoot(path, home)) ? block(WHY) : undefined;
});

const written = ({ name, args, targets }: Simple): ReadonlyArray<string> => {
  const edits = name === "sed" && args.some((arg) => arg.startsWith("-i"));
  if (!WRITERS.has(name) && !edits) return targets;
  const named = positionals(args);
  const lastOnly = name === "cp" || name === "mv" || name === "ln";
  return [...targets, ...(lastOnly ? named.slice(-1) : named)];
};

export const wikiCommand = Effect.fn("wiki.command")(function* (
  command: Simple,
  home: string,
) {
  const { name, args, here } = command;
  if (name === "git" && here !== null) {
    const [sub] = positionals(args);
    if (inAnyCheckout(here, home)) {
      if (
        sub === "branch" &&
        (args.includes("-f") || args.includes("-M")) &&
        args.includes("main")
      )
        return block(`Never move the wiki's local main. ${WHY}`);
      if (sub === "push" && args.some((arg) => /^(-f|--force|\+)/.test(arg)))
        return block(
          `Never force-push the wiki; a refused publish means fetch and rebase. ${WHY}`,
        );
    }
    if (sub && MUTATING_GIT.has(sub) && (yield* inRoot(here, home)))
      return block(WHY);
  }
  if (name === "jj") {
    const { repo, rest } = jjArgs(args);
    const [sub, verb] = rest;
    const where = repo === undefined ? here : place(repo, here, home);
    if (where !== null && sub) {
      if (
        (sub === "bookmark" || sub === "b") &&
        ["set", "s", "move", "m"].includes(verb ?? "") &&
        rest.slice(2).includes("main") &&
        inAnyCheckout(where, home)
      )
        return block(`Never move the wiki's local main. ${WHY}`);
      if (MUTATING_JJ.has(sub) && (yield* inRoot(where, home)))
        return block(WHY);
    }
  }
  const removes = name === "rm" || name === "trash" || name === "mv";
  for (const target of written(command)) {
    const path = place(target, here, home);
    if (path === null || (rootOnly(path, home) && !removes)) continue;
    if (yield* inRoot(path, home)) return block(WHY);
  }
  return undefined;
});
