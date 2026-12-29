# Review lens: cross-examination

You examine findings that other lenses of this review raised. If you did not run in the first round, read `lens-prompt.md` (beside this file) first. Your prompt lists each one verbatim, with its ID, the lenses that raised it, and its confidence note.

## Steps

For each finding in your batch:

1. Read the code the finding cites and the code around it.
2. **Refute** it: argue that it is wrong, overstated, or already handled elsewhere. Try to break it; do not judge whether it is plausible.
3. Apply the evidence bar from `lens-prompt.md` to the refutation. A refutation cites code you read. "This is probably handled" refutes nothing.
4. Report what the finding implies beyond itself: is it a symptom of a larger design problem, and does the same defect appear at other sites? Report those as new findings that meet the evidence bar. Do not repeat the original finding.

## Return format

Your final message holds two sections:

- **Verdicts**: one per finding ID: `upheld`, `downgraded` (with the new severity), or `refuted`, each with a reason and the `file:line` you read to reach it.
- **New findings**: in the `lens-prompt.md` findings format, each tagged with the finding ID that led to it.
