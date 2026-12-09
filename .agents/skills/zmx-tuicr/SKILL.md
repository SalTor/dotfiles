---
name: zmx-tuicr
description: Start a tuicr code review in a detached zmx session the user attaches to. Use when asked for a tuicr session, or a terminal review of a pull request, a revset or the working tree.
---

tuicr is a review TUI: it needs a terminal, which you lack. So you start it inside a zmx session and hand the user one `zmx attach` command. You never attach yourself.

Every `zmx` command runs with the sandbox off: in the sandbox zmx cannot reach its socket and prints `error: PermissionDenied`.

## Steps

1. **Pick the target and the checkout.** Run tuicr from the checkout of the repo under review (a jj workspace works):
   - a pull request: `tuicr pr <owner>/<repo>#<n>`
   - a commit range: `tuicr -r '<revset>'`
   - uncommitted changes: `tuicr -w`

2. **Name the session** `tuicr-<repo>-<pr number or short slug>`. If `zmx list --short` already shows that name, stop and give the user its attach command; replace it only when they say so.

3. **Create the session detached**, in the checkout:

   ```sh
   cd <checkout> && zmx run <name> -d true
   ```

   `zmx run` starts a plain bash without the user's profile, so tools installed through mise are missing from its PATH.

4. **Switch to fish, then start tuicr.** The user works in fish; `$SHELL` is zsh, which they do not use. Send each line separately, with `\r` as Enter:

   ```sh
   zmx send <name> $'exec fish -l\r'
   sleep 2
   zmx send <name> $'tuicr pr \'<owner>/<repo>#<n>\'\r'
   zmx set <name> tool=tuicr target=<repo>-pr-<n>
   ```

   `zmx set` values allow only letters, digits, `-`, `_` and `.`: a `/` or `#` is rejected.

   Single-quote the target inside the sent line, so no shell reads the `#` as a glob or a comment. Quitting tuicr then leaves the user in fish inside the session.

5. **Confirm tuicr is drawing.** Done when `pgrep -x tuicr` prints a pid and `zmx history <name> --vt | tail -c 3000` contains tuicr's `NORMAL` status line. If not, read `zmx history <name> | tail -40` for the error and fix it before handing over.

6. **Hand over.** Give the attach command in its own `bash` block, then one line each:
   - detach with `ctrl+\`; the review keeps running
   - `?` in tuicr lists its keys
   - comments stay local drafts until exported from tuicr (to the PR, or the clipboard)
   - `zmx kill <name>` ends the session when done
