// What a rule says about one tool call. A rule with nothing to say gives undefined.
export type Verdict =
  /** refuse the call; `why` goes to the model */
  | { readonly kind: "block"; readonly why: string }
  /** ask the person first */
  | { readonly kind: "ask"; readonly why: string }
  /** let it run and tell the model something */
  | { readonly kind: "hint"; readonly why: string };

export const block = (why: string): Verdict => ({ kind: "block", why });
export const ask = (why: string): Verdict => ({ kind: "ask", why });
export const hint = (why: string): Verdict => ({ kind: "hint", why });

/** the first block, else every ask as one, else the first hint */
export const strongest = (
  verdicts: ReadonlyArray<Verdict>,
): Verdict | undefined => {
  const blocked = verdicts.find((verdict) => verdict.kind === "block");
  if (blocked) return blocked;
  const asks = verdicts.filter((verdict) => verdict.kind === "ask");
  if (asks.length) return ask(asks.map((verdict) => verdict.why).join(" "));
  return verdicts[0];
};
