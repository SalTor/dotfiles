// Which docker commands in a shell command can leave something on the disk.
import { segments } from "./words.ts";

const MAKES = new Set(["build", "run", "create", "pull", "load", "import", "tag", "commit"]);
/** global flags of docker and compose that take a value */
const VALUED = new Set([
  "-c", "--context", "-H", "--host", "--config", "-l", "--log-level",
  "-f", "--file", "-p", "--project-name", "--profile", "--env-file", "--project-directory",
]);
const NAMING = new Set(["-t", "--tag", "--name"]);
/** words that run the command after them */
const PREFIX = new Set(["sudo", "time", "nohup", "exec", "command", "env", "then", "do", "else", "!", "{"]);

export interface Made {
  readonly verbs: ReadonlyArray<string>;
  readonly names: ReadonlyArray<string>;
}

const flagless = (words: ReadonlyArray<string>) => {
  let i = 0;
  while (words[i]?.startsWith("-")) i += VALUED.has(words[i]!) ? 2 : 1;
  return words.slice(i);
};

const verbOf = (program: string, args: ReadonlyArray<string>): string | undefined => {
  if (program === "sam")
    return args[0] === "build" || args[0] === "local" ? `sam ${args[0]}` : undefined;
  const [first, ...rest] = program === "docker-compose" ? ["compose", ...args] : flagless(args);
  const next = flagless(rest)[0];
  if (first === "compose")
    return next && ["up", "build", "run", "create", "pull"].includes(next)
      ? `compose ${next}`
      : undefined;
  if (first === "buildx") return next === "build" || next === "bake" ? `buildx ${next}` : undefined;
  if (first === "volume") return next === "create" ? "volume create" : undefined;
  if (first === "image" || first === "container" || first === "builder")
    return next && MAKES.has(next) ? next : undefined;
  return first && MAKES.has(first) ? first : undefined;
};

const namesIn = (verb: string, args: ReadonlyArray<string>) => {
  const names = args.flatMap((word, i) => {
    if (NAMING.has(word)) return args[i + 1] ?? [];
    return /^--(?:tag|name)=(.+)$/.exec(word)?.[1] ?? [];
  });
  const last = args.at(-1);
  if (["pull", "tag", "volume create"].includes(verb) && last && !last.startsWith("-") && !verb.endsWith(last))
    names.push(last);
  return names.filter((name) => !name.includes("$"));
};

/** null when nothing in the command would add to Docker's disk */
export const made = (command: string): Made | null => {
  const verbs = new Set<string>();
  const names = new Set<string>();
  for (const words of segments(command)) {
    let i = 0;
    while (words[i] !== undefined && (/^[A-Za-z_]\w*=/.test(words[i]!) || PREFIX.has(words[i]!))) i++;
    let program = words[i]?.split("/").at(-1);
    if (program === "xargs") {
      i = words.findIndex((word, at) => at > i && word.split("/").at(-1) === "docker");
      program = i < 0 ? undefined : "docker";
    }
    if (program !== "docker" && program !== "docker-compose" && program !== "sam") continue;
    const args = words.slice(i + 1);
    const verb = verbOf(program, args);
    if (!verb) continue;
    verbs.add(verb);
    for (const name of namesIn(verb, args)) names.add(name);
  }
  return verbs.size ? { verbs: [...verbs], names: [...names] } : null;
};
