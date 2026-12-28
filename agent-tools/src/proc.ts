// Running another program. A service, so tests answer for gh and jj without starting them.
import { spawn } from "node:child_process";
import { closeSync, openSync, readFileSync } from "node:fs";
import { Context, Data, type Duration, Effect, Layer, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly cwd?: string;
}

/** the program could not be started: not installed, or the folder is gone */
export class CommandMissing extends Data.TaggedError("CommandMissing")<{
  readonly command: string;
  readonly why: string;
}> {
  override get message(): string {
    return `could not start ${this.command}: ${this.why}`;
  }
}

/** the program ran and exited non-zero */
export class CommandFailed extends Data.TaggedError("CommandFailed")<{
  readonly command: string;
  readonly code: number;
  readonly said: string;
}> {
  override get message(): string {
    return `${this.command} exited ${this.code}${this.said ? `: ${this.said}` : ""}`;
  }
}

export interface OutlastOptions {
  readonly cwd: string;
  /** both streams go here, so it can be read while the program runs and after this one is gone */
  readonly log: string;
  readonly wait: Duration.Input;
}

export class Proc extends Context.Service<
  Proc,
  {
    readonly run: (
      command: string,
      args: ReadonlyArray<string>,
      options?: RunOptions,
    ) => Effect.Effect<Ran, CommandMissing>;
    /** run a program that may outlive this one: its result, or "running" once `wait` is over */
    readonly outlast: (
      command: string,
      args: ReadonlyArray<string>,
      options: OutlastOptions,
    ) => Effect.Effect<Ran | "running", CommandMissing>;
  }
>()("agent-tools/Proc") {
  static readonly layer = Layer.effect(
    Proc,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const text = <E>(bytes: Stream.Stream<Uint8Array, E>) =>
        Effect.map(Stream.runCollect(bytes), (chunks) =>
          Buffer.concat([...chunks]).toString("utf8"),
        );
      const run = Effect.fn("proc.run")(
        function* (
          command: string,
          args: ReadonlyArray<string>,
          options: RunOptions = {},
        ) {
          const child = yield* spawner.spawn(
            ChildProcess.make(command, [...args], {
              stdin: "ignore",
              extendEnv: true,
              ...(options.cwd !== undefined && { cwd: options.cwd }),
            }),
          );
          // read both streams while it runs: a full pipe would stop it
          const [stdout, stderr, code] = yield* Effect.all(
            [text(child.stdout), text(child.stderr), child.exitCode],
            { concurrency: "unbounded" },
          );
          return { code: Number(code), stdout, stderr };
        },
        Effect.scoped,
        (effect, command) =>
          Effect.mapError(
            effect,
            (error) => new CommandMissing({ command, why: error.message }),
          ),
      );
      // node's own spawn: Effect's stops the child when its scope closes, and this one must go on
      const outlast = Effect.fn("proc.outlast")(function* (
        command: string,
        args: ReadonlyArray<string>,
        options: OutlastOptions,
      ) {
        const exited = Effect.callback<Ran, CommandMissing>((resume) => {
          const missing = (cause: unknown) =>
            resume(
              Effect.fail(new CommandMissing({ command, why: String(cause) })),
            );
          try {
            const log = openSync(options.log, "w");
            const child = spawn(command, [...args], {
              cwd: options.cwd,
              detached: true,
              stdio: ["ignore", log, log],
            });
            closeSync(log);
            child.unref();
            child.once("error", missing);
            child.once("exit", (code) =>
              resume(
                Effect.sync(() => ({
                  code: code ?? 1,
                  stdout: readFileSync(options.log, "utf8"),
                  stderr: "",
                })),
              ),
            );
          } catch (cause) {
            missing(cause);
          }
        });
        return yield* exited.pipe(
          Effect.timeoutOrElse({
            duration: options.wait,
            orElse: () => Effect.succeed("running" as const),
          }),
        );
      });
      return Proc.of({ run, outlast });
    }),
  );
}

/** a command's stdout; CommandFailed when it exits non-zero */
export const output = Effect.fn("proc.output")(function* (
  command: string,
  args: ReadonlyArray<string>,
  options?: RunOptions,
) {
  const proc = yield* Proc;
  const ran = yield* proc.run(command, args, options);
  if (ran.code !== 0)
    return yield* new CommandFailed({
      command: `${command} ${args[0] ?? ""}`.trim(),
      code: ran.code,
      said: ran.stderr.trim() || ran.stdout.trim().slice(0, 400),
    });
  return ran.stdout;
});
