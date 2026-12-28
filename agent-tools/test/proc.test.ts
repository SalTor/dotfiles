// The real thing, on small programs.
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Proc, output } from "../src/proc.ts";

const Live = Layer.provide(Proc.layer, NodeServices.layer);
const folder = () => realpathSync(mkdtempSync(join(tmpdir(), "proc-")));

describe("proc", () => {
  it.live("gives stdout, a failure with its reason, and a missing program", () =>
    Effect.gen(function* () {
      const cwd = folder();
      assert.strictEqual(yield* output("sh", ["-c", "pwd"], { cwd }), `${cwd}\n`);
      const failed = yield* Effect.flip(output("sh", ["-c", "echo no >&2; exit 3"]));
      assert.strictEqual(failed.message, "sh -c exited 3: no");
      const missing = yield* Effect.flip(output("no-such-program", []));
      assert.strictEqual(missing._tag, "CommandMissing");
    }).pipe(Effect.provide(Live)),
  );

  it.live("outlast: a result in time, else it runs on", () =>
    Effect.gen(function* () {
      const cwd = folder();
      const log = join(cwd, "log");
      const proc = yield* Proc;
      const quick = yield* proc.outlast("sh", ["-c", "echo a; echo b >&2; exit 2"], { cwd, log, wait: "5 seconds" });
      assert.deepStrictEqual(quick, { code: 2, stdout: "a\nb\n", stderr: "" });
      const slow = yield* proc.outlast("sh", ["-c", "sleep 0.4; echo done"], { cwd, log, wait: "50 millis" });
      assert.strictEqual(slow, "running");
      yield* Effect.sleep("900 millis");
      assert.strictEqual(readFileSync(log, "utf8"), "done\n");
      const missing = yield* Effect.flip(proc.outlast("no-such-program", [], { cwd, log, wait: "1 second" }));
      assert.strictEqual(missing._tag, "CommandMissing");
    }).pipe(Effect.provide(Live)),
  );
});
