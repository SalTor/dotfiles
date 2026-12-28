// Proc answered by a function, and a record of what was asked.
import { Effect, Layer } from "effect";
import { CommandMissing, Proc, type Ran } from "../src/proc.ts";

export interface Call {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | undefined;
}

export type Answer = (call: Call) => string | Partial<Ran> | undefined;

/** an answer for a program that outlives its wait */
export const RUNNING = "still running";

/** `answer` gives a command's stdout, or its whole result; undefined is a program not installed */
export const fakeProc = (answer: Answer, calls: Call[] = []) =>
  Layer.sync(Proc, () => {
      const run = (
        command: string,
        args: ReadonlyArray<string>,
        options?: { readonly cwd?: string },
      ) =>
        Effect.suspend(() => {
          const call = { command, args, cwd: options?.cwd };
          calls.push(call);
          const said = answer(call);
          if (said === undefined)
            return Effect.fail(new CommandMissing({ command, why: "not found" }));
          return Effect.succeed({
            code: 0,
            stdout: "",
            stderr: "",
            ...(typeof said === "string" ? { stdout: said } : said),
          });
        });
      return Proc.of({
        run,
        outlast: (command, args, options) =>
          Effect.map(run(command, args, options), (ran) =>
            ran.stdout === RUNNING ? "running" : ran,
          ),
      });
  });
