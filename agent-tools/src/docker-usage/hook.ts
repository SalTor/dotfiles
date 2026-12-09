// The Claude Code hook: notes which session starts and ends a docker command that adds to the
// disk. It never blocks and never prints; a fault here must not stop the command.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { made } from "./command.ts";
import { append, COMMANDS, read, SNAPSHOTS, type Snapshot } from "./state.ts";

const HOUR = 3_600_000;

interface Payload {
  readonly tool_name?: string;
  readonly tool_use_id?: string;
  readonly session_id?: string;
  readonly transcript_path?: string;
  readonly cwd?: string;
  readonly tool_input?: { readonly command?: string; readonly run_in_background?: boolean };
}

export const note = (phase: string, payload: Payload, now: Date, dir?: string): boolean => {
  const command = payload.tool_input?.command;
  const id = payload.tool_use_id;
  if (payload.tool_name !== "Bash" || !command || !id) return false;
  const found = made(command);
  if (!found) return false;
  const at = now.toISOString();
  if (phase === "end") append(COMMANDS, { phase: "end", at, id }, dir);
  else
    append(
      COMMANDS,
      {
        phase: "start",
        at,
        id,
        session: payload.session_id ?? "",
        transcript: payload.transcript_path ?? "",
        cwd: payload.cwd ?? "",
        ...found,
        background: payload.tool_input?.run_in_background === true,
      },
      dir,
    );
  return true;
};

export const hook = (phase: string) => {
  try {
    const noted = note(phase, JSON.parse(readFileSync(0, "utf8")) as Payload, new Date());
    if (!noted || phase !== "end") return;
    // a day of builds can fill the disk between two daily snapshots
    const last = read<Snapshot>(SNAPSHOTS).at(-1);
    if (last && Date.now() - Date.parse(last.at) < HOUR) return;
    spawn(process.execPath, [new URL("./main.ts", import.meta.url).pathname, "snapshot"], {
      detached: true,
      stdio: "ignore",
    }).unref();
  } catch {
    // see above
  }
};
