// The PreToolUse hook: a tool call on stdin, a verdict out. Block is exit 2 with the reason on
// stderr; ask and hint are JSON on stdout; silence lets the call run.
//
// This runs before every Bash and edit call, so it imports Effect's modules one by one (the
// "effect" index doubles the start) and loads repo.ts only when a command needs it.
import { homedir } from "node:os";
import { text } from "node:stream/consumers";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import {
  approveByApi,
  feedbackByHand,
  needsRepo,
  sqlWrite,
  workspaceByHand,
} from "./commands.ts";
import { type World, simpleCommands } from "./shell.ts";
import { type Verdict, strongest } from "./verdict.ts";
import { wikiCommand, wikiEdit } from "./wiki.ts";

export interface Call {
  readonly tool: string;
  readonly command: string;
  /** the file an edit tool names */
  readonly file: string;
  readonly cwd: string;
}

const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

export const judge = Effect.fn("rules.judge")(function* (
  call: Call,
  world: World,
) {
  const { home } = world;
  if (EDITS.has(call.tool))
    return call.file ? yield* wikiEdit(call.file, call.cwd, home) : undefined;
  if (call.tool !== "Bash") return undefined;

  const commands = simpleCommands(call.command, call.cwd, world);
  const verdicts: Array<Verdict | undefined> = [];
  for (const command of commands)
    verdicts.push(
      yield* wikiCommand(command, home),
      workspaceByHand(command, home),
      yield* sqlWrite(command, call.command, home),
      approveByApi(command),
      feedbackByHand(command, call.command),
    );
  const quick = strongest(verdicts.filter((verdict) => verdict !== undefined));
  if (quick?.kind === "block" || !commands.some(needsRepo)) return quick;
  const { repoRules } = yield* Effect.promise(() => import("./repo.ts"));
  return (yield* repoRules(commands, call.command, home)) ?? quick;
});

const field = (from: unknown, name: string): unknown =>
  typeof from === "object" && from !== null
    ? (from as Record<string, unknown>)[name]
    : undefined;

const string = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** the harness's payload; undefined when it is not JSON */
const parseCall = (payload: string): Call | undefined => {
  let read: unknown;
  try {
    read = JSON.parse(payload);
  } catch {
    return undefined;
  }
  const input = field(read, "tool_input");
  return {
    tool: string(field(read, "tool_name")),
    command: string(field(input, "command")),
    file:
      string(field(input, "file_path")) || string(field(input, "notebook_path")),
    cwd: string(field(read, "cwd")) || process.cwd(),
  };
};

const say = (verdict: Verdict): void => {
  if (verdict.kind === "block") {
    console.error(verdict.why);
    process.exitCode = 2;
    return;
  }
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        ...(verdict.kind === "ask"
          ? {
              permissionDecision: "ask",
              permissionDecisionReason: verdict.why,
            }
          : { additionalContext: verdict.why }),
      },
    }),
  );
};

const hook = Effect.gen(function* () {
  const call = parseCall(yield* Effect.promise(() => text(process.stdin)));
  if (!call) return;
  const home = process.env.HOME || homedir();
  const verdict = yield* judge(call, { home, env: process.env });
  if (verdict) say(verdict);
});

export const run = (): Promise<void> =>
  Effect.runPromise(
    hook.pipe(
      Effect.provide(NodeFileSystem.layer),
      // a broken guard must never break the session: say so and let the call run
      Effect.catchCause((cause) =>
        Effect.sync(() => console.error(`rules: ${Cause.pretty(cause)}`)),
      ),
    ),
  );
