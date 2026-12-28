// What both programs share at the edge: the services, and a failure as one line on stderr, exit 1.
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { CliError } from "effect/cli";
import { Proc } from "./proc.ts";

export const Live = Layer.provideMerge(Proc.layer, NodeServices.layer);

export const main = <E extends { readonly message: string }>(
  name: string,
  program: Effect.Effect<void, E, Layer.Success<typeof Live>>,
): void =>
  program.pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        // the command line's own errors are already printed, with the usage
        if (!CliError.isCliError(error))
          console.error(`${name}: ${error.message}`);
        process.exitCode = 1;
      }),
    ),
    Effect.provide(Live),
    NodeRuntime.runMain,
  );
