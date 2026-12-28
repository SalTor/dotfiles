// LEDGER.md: one row per open workspace, saying what it is for. Sessions write it at the same
// time, so a row is added with one append, and only a removal rewrites the file.
import { Clock, Effect, FileSystem } from "effect";
import { Places } from "./places.ts";

export interface Row {
  readonly repo: string;
  readonly slug: string;
  readonly opened: string;
  readonly owner: string;
  readonly purpose: string;
}

export const parseRow = (line: string): Row | undefined => {
  const cells = line
    .split(/(?<!\\)\|/)
    .slice(1, -1)
    .map((cell) => cell.trim());
  const [repo, slug, opened, owner, purpose] = cells;
  return repo && slug && opened && /^\d{4}-\d\d-\d\d$/.test(opened)
    ? { repo, slug, opened, owner: owner ?? "", purpose: purpose ?? "" }
    : undefined;
};

const cell = (text: string): string =>
  text.replace(/\s+/g, " ").replace(/(?<!\\)\|/g, "\\|").trim();

export const formatRow = (row: Row): string =>
  `| ${[row.repo, row.slug, row.opened, row.owner, row.purpose].map(cell).join(" | ")} |`;

const read = Effect.fn("ledger.read")(function* () {
  const files = yield* FileSystem.FileSystem;
  const { ledger } = yield* Places;
  return (yield* files.exists(ledger))
    ? yield* files.readFileString(ledger)
    : "";
});

export const rows = Effect.fn("ledger.rows")(function* () {
  return (yield* read())
    .split("\n")
    .map(parseRow)
    .filter((row) => row !== undefined);
});

const today = Effect.map(Clock.currentTimeMillis, (now) => {
  const date = new Date(now);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
});

/** add a row unless the workspace has one; says whether it did */
export const addRow = Effect.fn("ledger.addRow")(function* (
  entry: Omit<Row, "opened">,
) {
  const files = yield* FileSystem.FileSystem;
  const { ledger } = yield* Places;
  const text = yield* read();
  const known = (yield* rows()).some(
    (row) => row.repo === entry.repo && row.slug === entry.slug,
  );
  if (known) return false;
  const line = `${formatRow({ ...entry, opened: yield* today })}\n`;
  yield* files.writeFileString(
    ledger,
    text && !text.endsWith("\n") ? `\n${line}` : line,
    { flag: "a" },
  );
  return true;
});

const dropWhere = Effect.fn("ledger.dropWhere")(function* (
  gone: (row: Row) => boolean,
) {
  const files = yield* FileSystem.FileSystem;
  const { ledger } = yield* Places;
  const lines = (yield* read()).split("\n");
  const kept = lines.filter((line) => {
    const row = parseRow(line);
    return !(row && gone(row));
  });
  if (kept.length < lines.length) {
    const next = `${ledger}.${process.pid}.tmp`;
    yield* files.writeFileString(next, kept.join("\n"));
    yield* files.rename(next, ledger);
  }
  return lines.length - kept.length;
});

/** drop a workspace's rows; says how many went */
export const dropRow = (repo: string, slug: string) =>
  dropWhere((row) => row.repo === repo && row.slug === slug);

/** what a row says when nobody gave a purpose */
export const NO_PURPOSE = "made by EnterWorktree, purpose not given";

/** The plugin's remove hook does not know the ledger, so rows nobody wrote a purpose for go once
 * their folder has. A row somebody described stays until `ws rm`. */
export const dropAbandoned = Effect.fn("ledger.dropAbandoned")(function* () {
  const files = yield* FileSystem.FileSystem;
  const { workspaces } = yield* Places;
  const gone = new Set<string>();
  for (const row of yield* rows())
    if (
      row.purpose === NO_PURPOSE &&
      !(yield* files.exists(`${workspaces}/${row.repo}/${row.slug}`))
    )
      gone.add(`${row.repo}/${row.slug}`);
  if (gone.size === 0) return 0;
  return yield* dropWhere(
    (row) =>
      row.purpose === NO_PURPOSE && gone.has(`${row.repo}/${row.slug}`),
  );
});
