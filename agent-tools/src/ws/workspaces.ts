// Making and removing a jj workspace.
import { Effect, FileSystem, Path } from "effect";
import { output } from "../proc.ts";
import { NO_PURPOSE, dropRow, rows } from "./ledger.ts";
import { Places, Refused, findFolder, folderOf, primaryOf } from "./places.ts";
import { type ReadyOptions, localFiles, ready } from "./ready.ts";

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

const checkSlug = (slug: string) =>
  SLUG.test(slug)
    ? Effect.void
    : Effect.fail(
        new Refused({ why: `${slug}: a slug is kebab-case, like fix-cart-header` }),
      );

/** the repo's name and primary checkout, from --repo or the folder this runs in */
const primaryFor = Effect.fn("workspaces.primaryFor")(function* (
  repo: string | undefined,
  cwd: string,
) {
  const path = yield* Path.Path;
  const files = yield* FileSystem.FileSystem;
  const { code, elsewhere } = yield* Places;
  const primary = repo
    ? (elsewhere[repo] ?? path.join(code, repo))
    : yield* primaryOf(cwd);
  if (path.dirname(primary) !== code && !Object.values(elsewhere).includes(primary))
    return yield* new Refused({
      why: `${primary} is not a checkout directly under ${code}; name one with --repo`,
    });
  if (!(yield* files.exists(path.join(primary, ".jj", "repo"))))
    return yield* new Refused({ why: `${primary} is not a jj checkout` });
  return { name: path.basename(primary), primary };
});

/** dotfiles is worked on in its checkout and pushed later, so new work starts from what is there */
const baseFor = (name: string) => (name === "dotfiles" ? "default@-" : "trunk()");

/** read a primary checkout's repo without snapshotting the work someone has in it */
const jj = (primary: string, ...args: ReadonlyArray<string>) =>
  output("jj", [...args, "-R", primary, "--ignore-working-copy"]);

/** `workspace add` and `forget` refuse --ignore-working-copy */
const jjWorkspace = (primary: string, ...args: ReadonlyArray<string>) =>
  output("jj", ["workspace", ...args, "-R", primary]);

const names = Effect.fn("workspaces.names")(function* (primary: string) {
  const listed = yield* jj(primary, "workspace", "list", "-T", 'name ++ "\\n"');
  return listed.split("\n").filter(Boolean);
});

export interface NewOptions extends ReadyOptions {
  readonly slug: string;
  readonly repo: string | undefined;
  /** left out, the repo's usual one */
  readonly base: string | undefined;
  readonly cwd: string;
}

export const create = Effect.fn("workspaces.create")(function* (
  options: NewOptions,
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* checkSlug(options.slug);
  const { name, primary } = yield* primaryFor(options.repo, options.cwd);
  const folder = yield* folderOf(name, options.slug);
  const revision = options.base ?? baseFor(name);
  if (yield* files.exists(folder))
    return yield* new Refused({ why: `${folder} already exists` });
  if ((yield* names(primary)).includes(options.slug))
    return yield* new Refused({
      why: `${name} already has a workspace named ${options.slug}; pick another slug`,
    });
  // `jj workspace add` makes the folder before it reads -r, so check the revision first
  const base = yield* jj(
    primary,
    "log",
    "--no-graph",
    "-r",
    revision,
    "-T",
    'commit_id.short() ++ " " ++ description.first_line() ++ "\\n"',
  );
  yield* files.makeDirectory(path.dirname(folder), { recursive: true });
  yield* jjWorkspace(
    primary,
    "add",
    "--name",
    options.slug,
    "-r",
    revision,
    folder,
  );
  return { name, folder, base: base.trim(), steps: yield* ready(folder, options) };
});

/** copied config that was changed in the workspace, so deleting the folder would lose it */
const changedConfig = Effect.fn("workspaces.changedConfig")(function* (
  primary: string,
  folder: string,
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const changed: string[] = [];
  for (const file of yield* localFiles(primary)) {
    const [ours, theirs] = [path.join(folder, file), path.join(primary, file)];
    if (!(yield* files.exists(ours))) continue;
    if ((yield* files.stat(ours)).type !== "File") continue;
    if ((yield* files.readFileString(ours)) !== (yield* files.readFileString(theirs)))
      changed.push(file);
  }
  return changed;
});

export interface RemoveOptions {
  readonly slug: string;
  readonly repo: string | undefined;
  readonly force: boolean;
  readonly cwd: string;
}

export const remove = Effect.fn("workspaces.remove")(function* (
  options: RemoveOptions,
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* checkSlug(options.slug);
  const { name, primary } = yield* primaryFor(options.repo, options.cwd);
  const folder = yield* findFolder(name, options.slug);
  if (options.cwd === folder || options.cwd.startsWith(folder + path.sep))
    return yield* new Refused({
      why: `this shell is in ${folder}; run it from elsewhere with --repo ${name}`,
    });
  const known = (yield* names(primary)).includes(options.slug);
  const there = yield* files.exists(folder);
  if (there && !(yield* files.exists(path.join(folder, ".jj"))))
    return yield* new Refused({ why: `${folder} is not a jj workspace` });

  if (there && !known && !options.force)
    return yield* new Refused({
      why: `${folder} is kept: ${name} has no workspace named ${options.slug}, so its work cannot be checked. See \`jj workspace list -R ${primary}\`; --force removes the folder`,
    });
  if (known && there && !options.force) {
    const reasons: string[] = [];
    // from inside, so jj records what is on disk before it is judged
    const work = yield* output(
      "jj",
      ["log", "--no-graph", "-r", "@ ~ empty()", "-T", '"x"'],
      { cwd: folder },
    );
    if (work) reasons.push("uncommitted changes");
    // what the dotfiles checkout already holds is not lost with the workspace
    const landed = name === "dotfiles" ? " ~ ::default@" : "";
    const commits = yield* jj(
      primary,
      "log",
      "--no-graph",
      "-r",
      `(::${options.slug}@- ~ ::trunk() ~ ::remote_bookmarks()${landed}) ~ empty()`,
      "-T",
      '"  " ++ change_id.short() ++ " " ++ description.first_line() ++ "\\n"',
    );
    if (commits.trim()) reasons.push(`commits that are on no remote:\n${commits.trimEnd()}`);
    const config = yield* changedConfig(primary, folder);
    if (config.length)
      reasons.push(`local config that differs from ${primary}: ${config.join(", ")}`);
    if (reasons.length)
      return yield* new Refused({
        why: `${name}/${options.slug} is kept, it has ${reasons.join("\n and ")}\n--force removes it (jj keeps the commits, not the local config)`,
      });
  }
  if (known) yield* jjWorkspace(primary, "forget", options.slug);
  if (there) yield* output("trash", [folder]);
  const dropped = yield* dropRow(name, options.slug);
  if (!known && !there && !dropped)
    return yield* new Refused({ why: `${name} has no workspace ${options.slug}` });
  return { name, forgot: known, trashed: there, dropped };
});

export interface Listed {
  readonly repo: string;
  readonly slug: string;
  readonly opened: string;
  readonly purpose: string;
  readonly problem: "" | "no folder" | "no ledger row";
}

/** the newest described commit of a workspace that trunk lacks: what it holds, when nobody wrote
 * what it is for */
const latestWork = Effect.fn("workspaces.latestWork")(function* (folder: string) {
  return yield* output("jj", [
    "log",
    "--no-graph",
    "--ignore-working-copy",
    "-R",
    folder,
    "-r",
    'latest((::@ ~ ::trunk()) ~ description(exact:""))',
    "-T",
    "description.first_line()",
  ]).pipe(
    Effect.match({
      onSuccess: (said) =>
        said.trim() ? `last commit: ${said.trim()}` : "no described commit that trunk lacks",
      onFailure: () => "jj could not read it",
    }),
  );
});

/** the ledger beside the folders on disk */
export const list = Effect.fn("workspaces.list")(function* (
  repo: string | undefined,
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { workspaces, wikiWorkspaces } = yield* Places;
  const listed = new Map<string, Listed>();
  for (const row of yield* rows())
    listed.set(`${row.repo}/${row.slug}`, { ...row, problem: "no folder" });
  for (const name of yield* files.readDirectory(workspaces)) {
    const folder = path.join(workspaces, name);
    if (name.startsWith(".") || (yield* files.stat(folder)).type !== "Directory")
      continue;
    for (const slug of yield* files.readDirectory(folder)) {
      // a script or note can sit beside the workspaces
      if ((yield* files.stat(path.join(folder, slug))).type !== "Directory")
        continue;
      if (!(yield* files.exists(path.join(folder, slug, ".jj")))) continue;
      const key = `${name}/${slug}`;
      const row = listed.get(key);
      listed.set(
        key,
        row
          ? { ...row, problem: "" }
          : { repo: name, slug, opened: "", purpose: "", problem: "no ledger row" },
      );
    }
  }
  if (yield* files.exists(wikiWorkspaces))
    for (const slug of yield* files.readDirectory(wikiWorkspaces))
      if (yield* files.exists(path.join(wikiWorkspaces, slug, ".jj")))
        // the ledger does not cover the wiki, so its missing row is no problem
        listed.set(`wiki/${slug}`, { repo: "wiki", slug, opened: "", purpose: "", problem: "" });
  const wanted = [...listed.values()]
    .filter((entry) => !repo || entry.repo === repo)
    .sort((a, b) => `${a.repo}/${a.slug}`.localeCompare(`${b.repo}/${b.slug}`));
  return yield* Effect.forEach(
    wanted,
    (entry) =>
      entry.problem !== "no folder" &&
      (entry.purpose === "" || entry.purpose === NO_PURPOSE)
        ? Effect.map(
            Effect.flatMap(findFolder(entry.repo, entry.slug), latestWork),
            (purpose) => ({ ...entry, purpose }),
          )
        : Effect.succeed(entry),
    { concurrency: 8 },
  );
});
