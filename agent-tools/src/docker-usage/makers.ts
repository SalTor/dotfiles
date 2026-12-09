// Which Claude session made a thing: by the name its command gave, else by when it appeared.
import { readFileSync } from "node:fs";
import type { Item } from "./docker.ts";
import type { Entry, Started } from "./state.ts";

const SLACK = 5_000;
/** how long a command with no recorded end is taken to have run */
const OPEN = 30 * 60_000;

export interface Maker {
  readonly sessions: ReadonlyArray<Started>;
  /** the command named it; otherwise it only appeared while the command ran */
  readonly sure: boolean;
}

const withTag = (name: string) => (/:[^/]*$/.test(name) ? name : `${name}:latest`);

export const makerOf = (item: Item, log: ReadonlyArray<Entry>): Maker | null => {
  if (!item.made) return null;
  const at = item.made.getTime();
  const ends = new Map(log.flatMap((e) => (e.phase === "end" ? [[e.id, Date.parse(e.at)] as const] : [])));
  const running = log.filter((e): e is Started => {
    if (e.phase !== "start") return false;
    const start = Date.parse(e.at);
    const end = e.background ? undefined : ends.get(e.id);
    return at >= start - SLACK && at <= (end ?? start + OPEN) + SLACK;
  });
  const named = running.filter((e) =>
    e.names.some((name) => item.names.includes(name) || item.names.includes(withTag(name))),
  );
  const pick = named.length ? named : running;
  const sessions = [...new Map(pick.map((e) => [e.session, e])).values()];
  return sessions.length ? { sessions, sure: named.length > 0 } : null;
};

/** the session's title, else the folder it ran in */
export const title = (entry: Started): string => {
  try {
    const found = [
      ...readFileSync(entry.transcript, "utf8").matchAll(/^\{"type":"(?:custom|ai)-title".*$/gm),
    ].at(-1);
    const row = JSON.parse(found?.[0] ?? "{}") as { customTitle?: string; aiTitle?: string };
    const name = row.customTitle ?? row.aiTitle;
    if (name) return name;
  } catch {
    // the transcript was cleaned up
  }
  return `${entry.cwd.split("/").slice(-2).join("/")} (${entry.session.slice(0, 8)})`;
};
