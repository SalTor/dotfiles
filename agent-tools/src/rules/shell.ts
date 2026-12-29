// A Bash call read as the shell would read it: each simple command, the files it redirects to and
// the folder it runs in. Follows variables the command sets, `cd`, ( ) and newlines.
import { basename, isAbsolute, join, resolve } from "node:path";

/** What cannot be known before the command runs: $(...), a loop variable. A NUL, so no real word
 * holds it. */
export const UNKNOWN = "\0";

export interface World {
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface Simple {
  /** the words as written, keywords such as `do` taken off */
  readonly words: ReadonlyArray<string>;
  /** the program's name without its folder, "" for a bare redirect */
  readonly name: string;
  readonly args: ReadonlyArray<string>;
  /** the files > and >> write to */
  readonly targets: ReadonlyArray<string>;
  /** the folder it runs in, null when that cannot be known */
  readonly here: string | null;
}

const expandHome = (path: string, home: string): string =>
  path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;

/** the absolute path a word names, or null when it cannot be known */
export const place = (
  word: string,
  here: string | null,
  home: string,
): string | null => {
  const path = expandHome(word, home);
  if (path.startsWith(UNKNOWN)) return null;
  if (isAbsolute(path)) return resolve(path);
  return here === null ? null : resolve(here, path);
};

/** heredoc bodies dropped, the line that opens each one kept */
const withoutHeredocs = (command: string): string =>
  command.replace(
    /(<<-?[ \t]*['"]?(\w+)['"]?[^\n]*\n)(?:.*?\n)??[ \t]*\2[ \t]*(?=\n|$)/gs,
    "$1",
  );

const KEYWORDS = new Set([
  "do",
  "then",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "{",
  "!",
  "time",
]);
const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s;

/** just past the ) that closes the ( at `start` */
const closing = (text: string, start: number): number => {
  let depth = 0,
    quote = "";
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (c === "\\" && quote !== "'") i++;
    else if (quote) quote = c === quote ? "" : quote;
    else if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return text.length;
};

const orEnd = (index: number, text: string): number =>
  index < 0 ? text.length : index;

const simple = (
  words: ReadonlyArray<string>,
  targets: ReadonlyArray<string>,
  here: string | null,
): Simple => {
  const at = words.findIndex((word) => !ASSIGNMENT.test(word));
  return {
    words,
    name: at < 0 ? "" : basename(words[at]!),
    args: at < 0 ? [] : words.slice(at + 1),
    targets,
    here,
  };
};

export const simpleCommands = (
  command: string,
  cwd: string | null,
  world: World,
): ReadonlyArray<Simple> => {
  const text = withoutHeredocs(command);
  const found: Simple[] = [];
  // a variable the command sets; null is one whose value cannot be known
  let vars = new Map<string, string | null>();
  let here = cwd;
  const outer: Array<{ here: string | null; vars: Map<string, string | null> }> =
    [];
  let words: string[] = [],
    targets: string[] = [],
    word = null as string | null,
    toFile = false,
    i = 0;

  const add = (more: string) => {
    word = (word ?? "") + more;
  };

  const endWord = () => {
    if (word !== null) {
      (toFile ? targets : words).push(word);
      toFile = false;
    }
    word = null;
  };

  const endCommand = () => {
    endWord();
    toFile = false;
    let run = words;
    const out = targets;
    words = [];
    targets = [];
    while (run.length && KEYWORDS.has(run[0]!)) run = run.slice(1);
    const sets = run[0] === "export" ? run.slice(1) : run;
    if (sets.length && sets.every((each) => ASSIGNMENT.test(each))) {
      for (const each of sets) {
        const [, name, value] = ASSIGNMENT.exec(each)!;
        vars.set(name!, expandHome(value!, world.home));
      }
      run = [];
    } else if (run[0] === "for" && run[1] !== undefined) vars.set(run[1], null);
    else if (run[0] === "read")
      for (const name of run.slice(1))
        if (!name.startsWith("-")) vars.set(name, null);
    if (run[0] === "cd") here = place(run[1] ?? "~", here, world.home);
    else if (run.length || out.length) found.push(simple(run, out, here));
  };

  /** the $ at i: moves past it, gives its value, and reads the commands inside $(...) */
  const dollar = (): string => {
    if (text.startsWith("$(", i)) {
      const start = i;
      i = closing(text, i + 1);
      if (!text.startsWith("$((", start))
        found.push(
          ...simpleCommands(text.slice(start + 2, i - 1), here, world),
        );
      return UNKNOWN;
    }
    const named = /\$(?:\{(\w+)\}|(\w+))/y;
    named.lastIndex = i;
    const match = named.exec(text);
    if (match) {
      i = named.lastIndex;
      const name = (match[1] ?? match[2])!;
      return (vars.has(name) ? vars.get(name) : world.env[name]) ?? UNKNOWN;
    }
    if (text.startsWith("${", i)) {
      const end = text.indexOf("}", i);
      i = end < 0 ? text.length : end + 1;
      return UNKNOWN;
    }
    i++;
    return "$";
  };

  while (i < text.length) {
    const c = text[i]!;
    if (words[0] === "[[" && !text.startsWith("]]", i) && "<>&|()".includes(c))
      i++; // these compare inside [[ ]]
    else if (c === "\\") {
      if (text[i + 1] !== "\n") add(text[i + 1] ?? "");
      i += 2;
    } else if (c === "'") {
      const end = orEnd(text.indexOf("'", i + 1), text);
      add(text.slice(i + 1, end));
      i = end + 1;
    } else if (c === '"') {
      add("");
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") {
          add(text[i + 1] ?? "");
          i += 2;
        } else if (text[i] === "$") add(dollar());
        else add(text[i++]!);
      }
      i++;
    } else if (c === "$") add(dollar());
    else if (c === "`") {
      add(UNKNOWN);
      i = orEnd(text.indexOf("`", i + 1), text) + 1;
    } else if (c === "#" && word === null) i = orEnd(text.indexOf("\n", i), text);
    else if (c === "<" || c === ">" || text.startsWith("&>", i)) {
      if (word !== null && /^\d+$/.test(word)) word = null; // the 2 of 2>
      endWord();
      const arrow = /&?>>?\|?|<{1,3}/y;
      arrow.lastIndex = i;
      const kind = arrow.exec(text)![0];
      i += kind.length;
      if (text[i] === "&") {
        const fd = /&[\d-]*/y;
        fd.lastIndex = i;
        i += fd.exec(text)![0].length;
      } else if (text[i] === "(") i = closing(text, i);
      else toFile = kind.includes(">");
    } else if (text.startsWith("((", i) && word === null && !words.length)
      i = closing(text, i);
    else if (";&|\n".includes(c)) {
      endCommand();
      i++;
    } else if (c === "(") {
      endCommand();
      outer.push({ here, vars: new Map(vars) });
      i++;
    } else if (c === ")") {
      endCommand();
      const before = outer.pop();
      if (before) ({ here, vars } = before);
      i++;
    } else if (/\s/.test(c)) {
      endWord();
      i++;
    } else {
      add(c);
      i++;
    }
  }
  endCommand();
  return found;
};

/** the words that are not flags */
export const positionals = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  args.filter((arg) => !arg.startsWith("-"));

/** jj's arguments with -R/--repository taken out */
export const jjArgs = (args: ReadonlyArray<string>) => {
  const rest: string[] = [];
  let repo: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if ((arg === "-R" || arg === "--repository") && i + 1 < args.length)
      repo = args[++i];
    else if (arg.startsWith("--repository=")) repo = arg.slice(13);
    else rest.push(arg);
  }
  return { repo, rest };
};
