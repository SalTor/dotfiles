// The cache must be on before Effect loads, so the hook is imported after it.
import { enableCompileCache } from "node:module";

enableCompileCache();
const { run } = await import("./hook.ts");
await run();
