// Which pull request: a number, a URL, owner/repo#n, a branch, or the one this checkout is on.
import { Data, Effect } from "effect";
import { Proc, output } from "../proc.ts";
import { type Repo, NoPullRequest, numberOfBranch } from "./github.ts";

export class UnknownRepo extends Data.TaggedError("UnknownRepo")<{
  readonly why: string;
}> {
  override get message(): string {
    return `${this.why}; pass --repo owner/name`;
  }
}

export type Target =
  | { readonly kind: "number"; readonly number: number; readonly repo?: Repo }
  | { readonly kind: "branch"; readonly branch: string }
  | { readonly kind: "here" };

export const parseTarget = (word: string | undefined): Target => {
  if (word === undefined) return { kind: "here" };
  const full =
    /^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+)(?:\/pull\/|#)(\d+)(?:[/?#].*)?$/.exec(
      word,
    );
  if (full)
    return {
      kind: "number",
      number: Number(full[3]),
      repo: { owner: full[1]!, name: full[2]! },
    };
  const number = /^#?(\d+)$/.exec(word);
  return number
    ? { kind: "number", number: Number(number[1]) }
    : { kind: "branch", branch: word };
};

export const parseRepo = (text: string): Repo | undefined => {
  const found =
    /^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(
      text.trim(),
    );
  return found ? { owner: found[1]!, name: found[2]! } : undefined;
};

/** --repo, else GH_REPO, else this checkout's origin (a jj workspace has no .git for gh to read) */
export const resolveRepo = Effect.fn("target.resolveRepo")(function* (
  flag: string | undefined,
) {
  const named = flag ?? process.env.GH_REPO;
  if (named) {
    const repo = parseRepo(named);
    return repo ?? (yield* new UnknownRepo({ why: `${named} is not a GitHub repo` }));
  }
  const proc = yield* Proc;
  const jj = yield* proc.run("jj", [
    "git",
    "remote",
    "list",
    "--ignore-working-copy",
  ]);
  if (jj.code === 0) {
    const url = /^origin\s+(\S+)/m.exec(jj.stdout)?.[1];
    const repo = url ? parseRepo(url) : undefined;
    return (
      repo ??
      (yield* new UnknownRepo({
        why: url
          ? `origin is ${url}, not GitHub (for GitLab use glab)`
          : "this checkout has no origin",
      }))
    );
  }
  const gh = yield* proc.run("gh", [
    "repo",
    "view",
    "--json",
    "nameWithOwner",
    "--jq",
    ".nameWithOwner",
  ]);
  const repo = gh.code === 0 ? parseRepo(gh.stdout) : undefined;
  return repo ?? (yield* new UnknownRepo({ why: "not in a GitHub checkout" }));
});

/** the bookmarks nearest below the working copy, off trunk */
const NEAREST =
  "heads(::@ & (bookmarks() | remote_bookmarks()) ~ ::trunk())";

const branchesHere = Effect.fn("target.branchesHere")(function* () {
  const listed = yield* output("jj", [
    "log",
    "--no-graph",
    "--ignore-working-copy",
    "-r",
    NEAREST,
    "-T",
    'bookmarks.map(|b| b.name()).join("\\n") ++ "\\n"',
  ]).pipe(
    Effect.catchTag("CommandFailed", () =>
      Effect.fail(
        new NoPullRequest({ what: "this folder: it is not a jj checkout, so name one" }),
      ),
    ),
  );
  return [...new Set(listed.split("\n").filter(Boolean))];
});

export const resolveNumber = Effect.fn("target.resolveNumber")(function* (
  target: Target,
  repo: Repo,
) {
  if (target.kind === "number") return target.number;
  if (target.kind === "branch") return yield* numberOfBranch(repo, target.branch);
  const branches = yield* branchesHere();
  for (const branch of branches) {
    const number = yield* numberOfBranch(repo, branch).pipe(
      Effect.catchTag("NoPullRequest", () => Effect.succeed(undefined)),
    );
    if (number !== undefined) return number;
  }
  return yield* new NoPullRequest({
    what: branches.length
      ? `the branches here (${branches.join(", ")})`
      : "this checkout: no bookmark between trunk and the working copy",
  });
});
