// Where checkouts and workspaces live, and what a workspace's path says about it.
import { Context, Data, Effect, FileSystem, Layer, Path } from "effect";

/** a refusal whose sentence says what to do instead */
export class Refused extends Data.TaggedError("Refused")<{
  readonly why: string;
}> {
  override get message(): string {
    return this.why;
  }
}

export class Places extends Context.Service<
  Places,
  {
    /** primary checkouts: <code>/<repo> */
    readonly code: string;
    /** workspaces: <workspaces>/<repo>/<slug> */
    readonly workspaces: string;
    readonly ledger: string;
  }
>()("agent-tools/Places") {
  static readonly at = (home: string) =>
    Layer.succeed(
      Places,
      Places.of({
        code: `${home}/code`,
        workspaces: `${home}/code/workspaces`,
        ledger: `${home}/code/workspaces/LEDGER.md`,
      }),
    );
}

export interface Workspace {
  readonly repo: string;
  readonly slug: string;
  readonly path: string;
}

/** the workspace a path names; undefined when it is not <workspaces>/<repo>/<slug> */
export const workspaceAt = Effect.fn("places.workspaceAt")(function* (
  folder: string,
) {
  const { workspaces } = yield* Places;
  const path = yield* Path.Path;
  const parts = path.relative(workspaces, folder).split(path.sep);
  const [repo, slug] = parts;
  return parts.length === 2 && repo && slug && repo !== ".."
    ? ({ repo, slug, path: folder } satisfies Workspace)
    : undefined;
});

/** the primary checkout of the jj repo that holds `folder`: a workspace's .jj/repo is a file
 * pointing at the primary's .jj/repo folder */
export const primaryOf = Effect.fn("places.primaryOf")(function* (
  folder: string,
) {
  const files = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let root = path.resolve(folder);
  while (!(yield* files.exists(path.join(root, ".jj")))) {
    const up = path.dirname(root);
    if (up === root)
      return yield* new Refused({ why: `${folder} is not in a jj checkout` });
    root = up;
  }
  const store = path.join(root, ".jj", "repo");
  const info = yield* files.stat(store);
  if (info.type === "Directory") return root;
  const target = (yield* files.readFileString(store)).trim();
  return path.dirname(
    path.dirname(path.resolve(path.join(root, ".jj"), target)),
  );
});
