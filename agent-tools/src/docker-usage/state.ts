// What docker-usage keeps between runs: who ran docker, and how big things were.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const STATE =
  process.env["DOCKER_USAGE_STATE"] ?? join(homedir(), ".local/state/docker-usage");
export const COMMANDS = "commands.jsonl";
export const SNAPSHOTS = "snapshots.jsonl";

/** one docker command a Claude session ran, without its text: that can hold passwords */
export interface Started {
  readonly phase: "start";
  readonly at: string;
  readonly id: string;
  readonly session: string;
  readonly transcript: string;
  readonly cwd: string;
  readonly verbs: ReadonlyArray<string>;
  readonly names: ReadonlyArray<string>;
  /** a background command: the hook sees it return at once, so its end is not known */
  readonly background: boolean;
}
export interface Ended {
  readonly phase: "end";
  readonly at: string;
  readonly id: string;
}
export type Entry = Started | Ended;

export interface Disk {
  readonly used: number;
  readonly size: number;
  readonly percent: number;
}
export interface Snapshot {
  readonly at: string;
  readonly disk: Disk | null;
  readonly owners: Readonly<Record<string, number>>;
  readonly warned: boolean;
}

export const append = (file: string, row: Entry | Snapshot, dir = STATE) => {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // a line this short is written whole, so sessions can append at the same time
  appendFileSync(join(dir, file), `${JSON.stringify(row)}\n`, { mode: 0o600 });
};

export const read = <Row extends Entry | Snapshot>(file: string, dir = STATE): Row[] => {
  let text: string;
  try {
    text = readFileSync(join(dir, file), "utf8");
  } catch {
    return [];
  }
  return text.split("\n").flatMap((line) => {
    try {
      return [JSON.parse(line) as Row];
    } catch {
      return [];
    }
  });
};
