/** Splits a shell command into simple commands, and those into words. Quotes are respected;
 * $( ) and ( ) count as separators, and heredoc bodies are dropped. */
export const segments = (command: string): string[][] => {
  const text = command
    .replace(/\\\n/g, " ")
    .replace(/(<<-?[ \t]*['"]?(\w+)['"]?[^\n]*\n)[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, "$1");
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let started = false;
  let quote = "";
  const endWord = () => {
    if (started) words.push(word);
    word = "";
    started = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"') word += text[++i] ?? "";
      else word += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (c === "\\") {
      word += text[++i] ?? "";
      started = true;
    } else if (";&|()\n`".includes(c)) endCommand();
    else if (c === " " || c === "\t") endWord();
    else {
      word += c;
      started = true;
    }
  }
  endCommand();
  return out;
};
