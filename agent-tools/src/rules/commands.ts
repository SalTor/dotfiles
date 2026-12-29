// Rules that need only the command: SQL writes, approving a PR, and the tools that replace a
// hand-typed sequence.
import { join, relative, sep } from "node:path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { type Simple, UNKNOWN, jjArgs, place } from "./shell.ts";
import { ask, block, hint } from "./verdict.ts";

const WRITE_SQL = new RegExp(
  String.raw`(?:^|[;(\s"'])(` +
    String.raw`insert\s+into|update\s+[\w."]+\s+set|delete\s+from|merge\s+into|truncate\s+(?:table\s+)?[a-z_"]|` +
    String.raw`drop\s+(?:table|schema|view|database|index|function|procedure|user|role|materialized)|` +
    String.raw`create\s+(?:table|schema|view|database|index|function|procedure|user|role|temp|temporary|or\s+replace|materialized|external)|` +
    String.raw`alter\s+(?:table|schema|view|database|user|role|default|function)|` +
    String.raw`grant\s|revoke\s|\\?copy\s+[\w."]+\s+from|unload\s*\(|vacuum\b)`,
  "i",
);

/** psql or mysql with a write: in its flags, a heredoc, or the file it is given */
export const sqlWrite = Effect.fn("commands.sqlWrite")(function* (
  { name, args, here }: Simple,
  whole: string,
  home: string,
) {
  if (name !== "psql" && name !== "mysql") return undefined;
  const files = yield* FileSystem.FileSystem;
  const texts: string[] = [];
  for (const [i, arg] of args.entries()) {
    const file =
      arg === "-f" || arg === "--file"
        ? args[i + 1]
        : arg.startsWith("--file=")
          ? arg.slice(7)
          : undefined;
    const path = file === undefined ? null : place(file, here, home);
    if (path !== null && !path.includes(UNKNOWN))
      texts.push(
        yield* files.readFileString(path).pipe(Effect.orElseSucceed(() => "")),
      );
  }
  const found = WRITE_SQL.exec([...texts, whole].join("\n"));
  return found
    ? ask(
        `${name} with a write or DDL statement ('${found[1]!.trim()}'). Run it only if the user asked for a write and named the target.`,
      )
    : undefined;
});

export const approveByApi = ({ name, args }: Simple) => {
  const text = args.join(" ");
  return name === "gh" &&
    args[0] === "api" &&
    text.includes("reviews") &&
    /event["']?\s*[:=]\s*["']?APPROVE/.test(text)
    ? ask("Approving a PR needs the user's go-ahead.")
    : undefined;
};

const ADD_VALUES = new Set([
  "--name",
  "-r",
  "--revision",
  "-m",
  "--message",
  "--sparse-patterns",
]);

/** a workspace added by hand under ~/code has no install, no local config and no ledger row */
export const workspaceByHand = ({ name, args, here }: Simple, home: string) => {
  if (name !== "jj") return undefined;
  const { rest } = jjArgs(args);
  if (rest[0] !== "workspace" || rest[1] !== "add") return undefined;
  if (rest.includes("--help") || rest.includes("-h")) return undefined;
  const folder = rest.find(
    (arg, i) => i > 1 && !arg.startsWith("-") && !ADD_VALUES.has(rest[i - 1]!),
  );
  const path = folder === undefined ? null : place(folder, here, home);
  const code = join(home, "code");
  if (path === null || !path.startsWith(code + sep)) return undefined;
  const parts = relative(join(code, "workspaces"), path).split(sep);
  const [repo, slug] =
    parts.length === 2 && parts[0] !== ".." ? parts : ["<repo>", "<slug>"];
  return block(
    `Make it with: ws new ${slug} --repo ${repo} --for "what it is for" [--base <rev>]. It adds the ` +
      "workspace under ~/code/workspaces, copies the local config, trusts the folder, installs and " +
      "writes the ledger row. To move this session into a new one, use EnterWorktree instead.",
  );
};

const PR_FIELDS = new Set([
  "comments",
  "reviews",
  "latestReviews",
  "reviewThreads",
]);
const SENDS =
  /^(-X.*|--method(=.*)?|-f|-F|--field|--raw-field|--input(=.*)?)$/s;
const FEEDBACK =
  /(^|\/)repos\/[^/]+\/[^/]+\/(pulls|issues)\/[^/]+\/(comments|reviews)\b/;

const readsFeedback = (args: ReadonlyArray<string>, whole: string): boolean => {
  if (args[0] === "pr" && args[1] === "view") {
    const fields = args.flatMap((arg, i) =>
      arg.startsWith("--json=")
        ? arg.slice(7).split(",")
        : args[i - 1] === "--json"
          ? arg.split(",")
          : [],
    );
    return (
      fields.some((field) => PR_FIELDS.has(field)) ||
      args.includes("--comments") ||
      args.includes("-c")
    );
  }
  if (args[0] !== "api") return false;
  if (args.includes("graphql"))
    return whole.includes("reviewThreads") && !whole.includes("mutation");
  return (
    !args.some((arg) => SENDS.test(arg)) &&
    args.some((arg) => FEEDBACK.test(arg))
  );
};

export const feedbackByHand = ({ name, args }: Simple, whole: string) =>
  name === "gh" && readsFeedback(args, whole)
    ? hint(
        "`prctx [number|url|branch] [--repo owner/name]` reads a pull request's state, checks, unresolved " +
          "threads, reviews and comments in one call (--json for a script, --since review for what is new). " +
          "Use it for the next read of this kind.",
      )
    : undefined;

// What repo.ts judges, told from the words alone so that it is loaded only for these.

export const isAbandon = ({ name, args }: Simple): boolean =>
  name === "jj" && jjArgs(args).rest[0] === "abandon";

/** the command that opens a PR for review, if this is one */
export const opening = ({ name, args }: Simple): string | undefined => {
  const [noun, verb] = args;
  if (name === "gh" && noun === "pr") {
    if (verb === "create" && !args.includes("--draft") && !args.includes("-d"))
      return "gh pr create";
    if (verb === "ready" && !args.includes("--undo")) return "gh pr ready";
  }
  if (name === "glab" && noun === "mr") {
    if (verb === "create" && !args.includes("--draft")) return "glab mr create";
    if (verb === "update" && args.some((arg) => arg.includes("--ready")))
      return "glab mr update --ready";
  }
  return undefined;
};

export const needsRepo = (command: Simple): boolean =>
  isAbandon(command) || opening(command) !== undefined;
