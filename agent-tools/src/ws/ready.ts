// A new workspace has the tracked files and nothing else. This makes it usable: local config copied
// from the primary checkout, Claude's folder trust, an install, a ledger row. Each step is safe to
// repeat, and one that fails is reported while the rest still run.
import { glob } from "node:fs/promises";
import { Data, Effect, FileSystem, Path } from "effect";
import { Proc, output } from "../proc.ts";
import { addRow, dropAbandoned } from "./ledger.ts";
import { primaryOf, workspaceAt } from "./places.ts";

/** The plugin's hook is cut off at 60 s. pnpm is slow the first time it meets a lockfile, so an
 * install that needs longer goes on without this program. */
const INSTALL_WAIT = "40 seconds";

const INSTALLS: ReadonlyArray<readonly [lockfile: string, ...command: string[]]> =
  [
    ["pnpm-lock.yaml", "pnpm", "install", "--frozen-lockfile"],
    ["bun.lock", "bun", "install", "--frozen-lockfile"],
    ["bun.lockb", "bun", "install", "--frozen-lockfile"],
    ["yarn.lock", "yarn", "install"],
    ["package-lock.json", "npm", "ci"],
    ["uv.lock", "uv", "sync", "--frozen"],
  ];

class SetupFailed extends Data.TaggedError("SetupFailed")<{
  readonly why: string;
}> {
  override get message(): string {
    return this.why;
  }
}

export interface Step {
  readonly step: string;
  readonly ok: boolean;
  readonly said: string;
}

/** the gitignored files a new checkout needs: .worktreeinclude's patterns, else every .env */
export const localFiles = Effect.fn("ready.localFiles")(function* (
  primary: string,
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const include = path.join(primary, ".worktreeinclude");
  const listed = (yield* files.exists(include))
    ? (yield* files.readFileString(include))
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"))
    : [".env", "*/.env", "*/*/.env", "*/*/*/.env"];
  // node's own: Effect's Glob matches a path, it does not walk folders
  const found = yield* Effect.tryPromise({
    try: async () => {
      const matches: string[] = [];
      for await (const match of glob(listed, {
        cwd: primary,
        exclude: (name: string) => name === "node_modules" || name === ".jj",
      }))
        matches.push(match);
      return matches;
    },
    catch: (cause) => new SetupFailed({ why: `reading ${primary}: ${cause}` }),
  });
  return [...new Set(found)].sort();
});

const copyLocal = Effect.fn("ready.copyLocal")(function* (
  primary: string,
  folder: string,
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const copied: string[] = [];
  for (const file of yield* localFiles(primary)) {
    const to = path.join(folder, file);
    if (yield* files.exists(to)) continue;
    yield* files.makeDirectory(path.dirname(to), { recursive: true });
    yield* files.copy(path.join(primary, file), to);
    copied.push(file);
  }
  return copied.length ? `copied ${copied.join(", ")}` : "nothing to copy";
});

const install = Effect.fn("ready.install")(function* (folder: string) {
  const proc = yield* Proc;
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  for (const [lockfile, command, ...args] of INSTALLS) {
    if (!(yield* files.exists(path.join(folder, lockfile)))) continue;
    const line = [command, ...args].join(" ");
    const log = path.join(folder, ".jj", "ws-install.log");
    const ran = yield* proc.outlast(command!, args, {
      cwd: folder,
      log,
      wait: INSTALL_WAIT,
    });
    if (ran === "running")
      return `${line} is still running, do not start another; it writes to ${log}`;
    if (ran.code !== 0)
      return yield* new SetupFailed({
        why: `${line} exited ${ran.code}: ${ran.stdout.trim().slice(-600)}`,
      });
    return line;
  }
  return "no lockfile";
});

export interface ReadyOptions {
  readonly purpose: string;
  readonly owner: string;
}

export const ready = Effect.fn("ready.ready")(function* (
  folder: string,
  options: ReadyOptions,
) {
  const attempt = <E extends { readonly message: string }, R>(
    step: string,
    work: Effect.Effect<string, E, R>,
  ) =>
    work.pipe(
      Effect.match({
        onSuccess: (said): Step => ({ step, ok: true, said }),
        onFailure: (error): Step => ({ step, ok: false, said: error.message }),
      }),
    );
  const trust = attempt(
    "trust",
    Effect.as(output("claude-trust-workspace", [folder]), "folder trusted"),
  );
  const workspace = yield* workspaceAt(folder);
  // the hook also makes workspaces elsewhere (the vault's); those get what they always got
  if (!workspace) return [yield* trust];
  const primary = yield* primaryOf(folder);
  return [
    yield* attempt("local config", copyLocal(primary, folder)),
    yield* trust,
    yield* attempt(
      "ledger",
      Effect.map(
        Effect.andThen(dropAbandoned(), addRow({
          repo: workspace.repo,
          slug: workspace.slug,
          owner: options.owner,
          purpose: options.purpose,
        })),
        (added) => (added ? "row added" : "already has a row"),
      ),
    ),
    // last, so a slow install costs nothing else
    yield* attempt("install", install(folder)),
  ];
});
