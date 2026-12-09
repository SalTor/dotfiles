import type { Item, Use } from "./docker.ts";
import { makerOf, title } from "./makers.ts";
import type { Disk, Entry, Snapshot, Started } from "./state.ts";

const DAY = 86_400_000;
export const FULL = 80;

export const gb = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n > 0 ? "<1 MB" : "0";
const growth = (n: number) => (Math.abs(n) < 1e6 ? "0" : `${n > 0 ? "+" : "-"}${gb(Math.abs(n))}`);
const day = (at: Date) => at.toISOString().slice(0, 10);

export const byOwner = (items: ReadonlyArray<Item>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const item of items) out[item.owner] = (out[item.owner] ?? 0) + item.bytes;
  return out;
};

/** the newest snapshot at least `days` old, else the oldest there is */
export const before = (snapshots: ReadonlyArray<Snapshot>, now: Date, days = 7) =>
  snapshots.findLast((s) => now.getTime() - Date.parse(s.at) >= days * DAY) ?? snapshots[0];

export const growers = (owners: Readonly<Record<string, number>>, since: Snapshot | undefined) =>
  since
    ? Object.entries(owners)
        .map(([owner, size]) => ({ owner, grew: size - (since.owners[owner] ?? 0) }))
        .filter((row) => row.grew >= 1e8)
        .sort((a, b) => b.grew - a.grew)
        .slice(0, 3)
    : [];

/** warn when it is full, once a day unless it got clearly fuller */
export const shouldWarn = (disk: Disk | null, snapshots: ReadonlyArray<Snapshot>, now: Date) => {
  if (!disk || disk.percent < FULL) return false;
  const last = snapshots.findLast((s) => s.warned);
  if (!last || now.getTime() - Date.parse(last.at) >= 0.9 * DAY) return true;
  return disk.percent >= (last.disk?.percent ?? 0) + 5;
};

const table = (rows: ReadonlyArray<ReadonlyArray<string>>) => {
  const width = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  return rows.map((row) => row.map((cell, i) => cell.padEnd(width[i]!)).join("  ").trimEnd()).join("\n");
};
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const useOf = (items: ReadonlyArray<Item>): Use =>
  items.some((i) => i.use === "running") ? "running" : items.some((i) => i.use === "stopped") ? "stopped" : "no";

const madeBy = (items: ReadonlyArray<Item>, log: ReadonlyArray<Entry>, name: (e: Started) => string) => {
  const biggest = [...items].sort((a, b) => b.bytes - a.bytes);
  const found = new Map<string, string>();
  for (const item of biggest) {
    const maker = makerOf(item, log);
    for (const entry of maker?.sessions ?? []) {
      const said = maker!.sure || maker!.sessions.length === 1 ? name(entry) : `maybe ${name(entry)}`;
      if (!found.has(entry.session)) found.set(entry.session, said);
    }
  }
  if (found.size) return [...found.values()].slice(0, 2).join("; ") + (found.size > 2 ? `; ${found.size - 2} more` : "");
  const dates = items.flatMap((i) => (i.made ? [i.made.getTime()] : []));
  if (items.length === 1 && items[0]!.made) return "not logged";
  return dates.length ? `not logged, newest ${day(new Date(Math.max(...dates)))}` : "";
};

export interface Seen {
  readonly items: ReadonlyArray<Item>;
  readonly disk: Disk | null;
  readonly log: ReadonlyArray<Entry>;
  readonly snapshots: ReadonlyArray<Snapshot>;
  readonly now: Date;
  readonly name?: (entry: Started) => string;
}

export const report = ({ items, disk, log, snapshots, now, name = title }: Seen, all = false): string => {
  const owners = Object.entries(byOwner(items)).sort((a, b) => b[1] - a[1]);
  const since = before(snapshots, now);
  const shown = all ? owners : owners.filter(([, size]) => size >= 1e8);
  const total = owners.reduce((sum, [, size]) => sum + size, 0);
  const rows = shown.map(([owner, size]) => {
    const mine = items.filter((i) => i.owner === owner);
    return [
      short(owner, 44),
      gb(size),
      since ? growth(size - (since.owners[owner] ?? 0)) : "-",
      useOf(mine),
      short(madeBy(mine, log, name), 70),
    ];
  });
  const out = [
    disk
      ? `Docker disk: ${disk.percent}% full, ${gb(disk.used)} of ${gb(disk.size)}. Docker accounts for ${gb(total)} of it.`
      : `Docker holds ${gb(total)}. No running container could say how full the disk is.`,
    "",
    table([["OWNER", "SIZE", since ? `SINCE ${since.at.slice(0, 10)}` : "GROWTH", "IN USE", "MADE BY"], ...rows]),
  ];
  const hidden = owners.length - shown.length;
  if (hidden) out.push("", `${hidden} smaller ones left out: --all shows them.`);
  out.push("", "docker-usage items <owner> lists what an owner holds. Nothing here deletes anything.");
  return out.join("\n");
};

export const list = ({ items, log, name = title }: Seen, owner: string): string => {
  const mine = items.filter((i) => i.owner === owner).sort((a, b) => b.bytes - a.bytes);
  if (!mine.length) return `Nothing is owned by "${owner}". Run docker-usage --all for the names.`;
  return table([
    ["KIND", "SIZE", "IN USE", "MADE", "NAME", "MADE BY"],
    ...mine.map((i) => [
      i.kind, gb(i.bytes), i.use, i.made ? day(i.made) : "", short(i.name, 70), short(madeBy([i], log, name), 60),
    ]),
  ]);
};
