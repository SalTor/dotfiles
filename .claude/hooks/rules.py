#!/usr/bin/env python3
"""Hard rules from CLAUDE.md and the skills, enforced as Claude Code hooks.

  rules.py pre    PreToolUse (Bash, Edit, Write, MultiEdit, NotebookEdit)

pre:
  pr-gate   gh pr create (not --draft) / gh pr ready / glab mr ... --ready while a commit
            in trunk()..head is new or edited in the review ledger: block, unless the
            command says "Not reviewed before opening."
  approve   gh api review with event APPROVE: ask
  abandon   jj abandon of a commit with a bookmark on it or a descendant: block
  sql       psql / mysql with a write or DDL statement: ask
  wiki      writes to ~/wiki outside its Claude worktrees, or moving wiki main: block
  ws        jj workspace add under ~/code by hand: block, naming the `ws new` line
  prctx     gh reading a pull request's comments, reviews or threads: allow, naming prctx

Exit 2 blocks and sends stderr to the model. An "ask" prints PreToolUse JSON.
Any internal error lets the call through: a broken guard must not break the session.
"""

import json
import os
import re
import shlex
import subprocess
import sys

HOME = os.path.expanduser("~")
WIKI = os.path.join(HOME, "wiki")
WIKI_WORKTREES = os.path.join(WIKI, ".claude", "worktrees")
LEDGER_PY = os.path.join(HOME, "dotfiles", ".agents", "skills", "review", "ledger.py")

# --- shell parsing ------------------------------------------------------------

SEPARATORS = {";", "&", "&&", "|", "||", "(", ")", "\n"}


def strip_heredocs(command):
    """Drop heredoc bodies, keeping the line that opens each one."""
    return re.sub(r"(<<-?[ \t]*['\"]?(\w+)['\"]?[^\n]*\n)(?:.*?\n)??[ \t]*\2[ \t]*(?=\n|$)", r"\1",
                  command, flags=re.S)


def segments(command):
    """Split a command into simple commands, respecting quotes. [] if it can't be parsed."""
    text = strip_heredocs(command)
    try:
        lex = shlex.shlex(text, posix=True, punctuation_chars=";&|()")
        lex.whitespace_split = True
        lex.commenters = ""
        tokens = list(lex)
    except ValueError:
        return []
    out, cur = [], []
    for t in tokens:
        if t in SEPARATORS or (t and set(t) <= set(";&|()")):
            if cur:
                out.append(cur)
            cur = []
        else:
            cur.append(t)
    if cur:
        out.append(cur)
    return out


def program(seg):
    """(name, args) of a simple command, skipping VAR=value prefixes."""
    i = 0
    while i < len(seg) and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", seg[i]):
        i += 1
    if i >= len(seg):
        return None, []
    return os.path.basename(seg[i]), seg[i + 1:]


def resolve(path, cwd):
    path = os.path.expandvars(os.path.expanduser(path))
    return os.path.normpath(path if os.path.isabs(path) else os.path.join(cwd, path))


def run_dirs(command, cwd):
    """Directory each segment runs in, following cd."""
    here, out = cwd, []
    for seg in segments(command):
        name, args = program(seg)
        if name == "cd" and args:
            here = resolve(args[0], here)
            continue
        out.append((seg, here))
    return out


def run(cmd, cwd, timeout=20):
    try:
        r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout,
                           stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout if r.returncode == 0 else None


def jj_args(args):
    """(repo, subcommand args) for jj, taking -R/--repository out."""
    repo, rest, i = None, [], 0
    while i < len(args):
        a = args[i]
        if a in ("-R", "--repository") and i + 1 < len(args):
            repo, i = args[i + 1], i + 2
            continue
        if a.startswith("--repository="):
            repo = a.split("=", 1)[1]
        else:
            rest.append(a)
        i += 1
    return repo, rest


# --- pr-gate ------------------------------------------------------------------

def pr_gate(seg, here, command):
    name, args = program(seg)
    joined = " ".join(args)
    if name == "gh" and args[:2] == ["pr", "create"]:
        if "--draft" in args or "-d" in args:
            return None
        what = "gh pr create"
    elif name == "gh" and args[:2] == ["pr", "ready"]:
        if "--undo" in args:
            return None
        what = "gh pr ready"
    elif name == "glab" and args[:2] == ["mr", "create"] and "--draft" not in args:
        what = "glab mr create"
    elif name == "glab" and args[:2] == ["mr", "update"] and "--ready" in joined:
        what = "glab mr update --ready"
    else:
        return None
    if "Not reviewed before opening." in command:
        return None
    if run(["jj", "workspace", "root"], here) is None or not os.path.isfile(LEDGER_PY):
        return None
    head = "@"
    for flag in ("--head", "-H", "--source-branch", "-s"):
        if flag in args and args.index(flag) + 1 < len(args):
            head = args[args.index(flag) + 1]
    if what == "gh pr ready":
        number = next((a for a in args[2:] if not a.startswith("-")), None)
        ref = run(["gh", "pr", "view", *([number] if number else []), "--json", "headRefName",
                   "-q", ".headRefName"], here, timeout=15)
        if ref and ref.strip() and run(["jj", "log", "--no-graph", "-r", ref.strip(), "-T", "''"], here) is not None:
            head = ref.strip()
    revs = run(["jj", "log", "--no-graph", "-r", f"trunk()..({head}) ~ empty()", "-T",
                'commit_id ++ "\\n"'], here)
    if not revs:
        return None
    commits = revs.split()
    out = run([sys.executable, LEDGER_PY, "check", *commits], here, timeout=60)
    if out is None:
        return None
    unreviewed = [l for l in out.splitlines() if l.split()[:1] in (["new"], ["edited"])]
    if not unreviewed:
        return None
    return (f"{what} is gated on a review of the commits it carries (pr skill, step 3a). "
            f"Not reviewed:\n  " + "\n  ".join(unreviewed) +
            "\nRun the review skill on them first. If the user said to skip the review, put "
            "\"Not reviewed before opening.\" in the PR body and retry.")


def approve_via_api(seg):
    name, args = program(seg)
    if name == "gh" and args[:1] == ["api"] and "reviews" in " ".join(args):
        if re.search(r"event[\"']?\s*[:=]\s*[\"']?APPROVE", " ".join(args)):
            return "Approving a PR needs the user's go-ahead."
    return None


# --- abandon ------------------------------------------------------------------

def abandon_guard(seg, here):
    name, args = program(seg)
    if name != "jj":
        return None
    repo, rest = jj_args(args)
    if rest[:1] != ["abandon"]:
        return None
    revs = [a for a in rest[1:] if not a.startswith("-")]
    revset = " | ".join(f"({r})" for r in revs) or "@"
    where = resolve(repo, here) if repo else here
    out = run(["jj", "log", "--no-graph", "--ignore-working-copy", "-r",
               f"descendants({revset}) & (bookmarks() | remote_bookmarks())",
               "-T", 'change_id.short() ++ " " ++ bookmarks ++ "\\n"'], where)
    if not out or not out.strip():
        return None
    op = (run(["jj", "op", "log", "--no-graph", "--ignore-working-copy", "-n", "1", "-T", "id.short()"], where) or "?").strip()
    return ("jj abandon refused: these bookmarked commits are the target or descend from it:\n  "
            + "\n  ".join(out.strip().splitlines())
            + f"\nAbandon only a commit you created this session with nothing bookmarked above it. "
            f"Current op: {op}.")


# --- sql ----------------------------------------------------------------------

WRITE_SQL = re.compile(
    r"(?:^|[;(\s\"'])("
    r"insert\s+into|update\s+[\w.\"]+\s+set|delete\s+from|merge\s+into|truncate\s+(?:table\s+)?[a-z_\"]|"
    r"drop\s+(?:table|schema|view|database|index|function|procedure|user|role|materialized)|"
    r"create\s+(?:table|schema|view|database|index|function|procedure|user|role|temp|temporary|or\s+replace|materialized|external)|"
    r"alter\s+(?:table|schema|view|database|user|role|default|function)|"
    r"grant\s|revoke\s|\\?copy\s+[\w.\"]+\s+from|unload\s*\(|vacuum\b"
    r")",
    re.IGNORECASE,
)


def sql_text(args, here, command):
    parts = []
    for i, a in enumerate(args):
        if a in ("-f", "--file") and i + 1 < len(args):
            path = resolve(args[i + 1], here)
            if os.path.isfile(path):
                with open(path, errors="replace") as f:
                    parts.append(f.read())
        elif a.startswith("--file="):
            path = resolve(a.split("=", 1)[1], here)
            if os.path.isfile(path):
                with open(path, errors="replace") as f:
                    parts.append(f.read())
    parts.append(command)  # -c / -e text and heredocs are in the raw command
    return "\n".join(parts)


def sql_guard(seg, here, command):
    name, args = program(seg)
    if name not in ("psql", "mysql"):
        return None
    m = WRITE_SQL.search(sql_text(args, here, command))
    if not m:
        return None
    return (f"{name} with a write or DDL statement ({m.group(1).strip()!r}). Run it only if the "
            "user asked for a write and named the target.")


# --- where a write lands --------------------------------------------------------
#
# The wiki rule asks which folder each write goes to, so it reads the command as the shell
# would: variables the command sets, `cd` inside ( ), a newline ending a command. What cannot
# be known here ($(...), a loop variable) is UNKNOWN, and a path that starts with it is let
# through: it is not a path relative to cwd.

UNKNOWN = "\0"
KEYWORDS = {"do", "then", "else", "elif", "if", "while", "until", "{", "!", "time"}
ASSIGNMENT = re.compile(r"^([A-Za-z_]\w*)=(.*)$", re.S)


def closing(text, i):
    """Index just past the ) that closes the ( at i."""
    depth, quote = 0, ""
    while i < len(text):
        c = text[i]
        if c == "\\" and quote != "'":
            i += 1
        elif quote:
            quote = "" if c == quote else quote
        elif c in "'\"":
            quote = c
        elif c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
            if not depth:
                return i + 1
        i += 1
    return len(text)


def variable(text, i, env):
    """(value, next index, command inside $(...) or None) of the $ at i."""
    if text.startswith("$(", i):
        end = closing(text, i + 1)
        return UNKNOWN, end, None if text.startswith("$((", i) else text[i + 2:end - 1]
    m = re.compile(r"\$(?:\{(\w+)\}|(\w+))").match(text, i)
    if m:
        name = m[1] or m[2]
        value = env[name] if name in env else os.environ.get(name)
        return UNKNOWN if value is None else value, m.end(), None
    if text.startswith("${", i):
        end = text.find("}", i)
        return UNKNOWN, len(text) if end < 0 else end + 1, None
    return "$", i + 1, None


def wiki_writes(command, cwd):
    """Yield (words, redirect targets, folder) of each simple command; folder None is unknown."""
    text, env = strip_heredocs(command), {}
    here, stack = cwd, []
    words, targets, word, redirect, i = [], [], None, False, 0

    def end_word():
        nonlocal word, redirect
        if word is not None:
            (targets if redirect else words).append(word)
            redirect = False
        word = None

    def end_command():
        nonlocal here, words, targets, redirect
        end_word()
        redirect = False
        run, out = words, targets
        words, targets = [], []
        while run and run[0] in KEYWORDS:
            run = run[1:]
        sets = run[1:] if run[:1] == ["export"] else run
        if sets and all(ASSIGNMENT.match(w) for w in sets):
            for w in sets:
                name, value = ASSIGNMENT.match(w).groups()
                env[name] = os.path.expanduser(value)
            run = []
        elif run[:1] == ["for"] and len(run) > 1:
            env[run[1]] = None
        elif run[:1] == ["read"]:
            env.update({w: None for w in run[1:] if not w.startswith("-")})
        if run[:1] == ["cd"]:
            here = place(run[1] if len(run) > 1 else "~", here)
        elif run or out:
            return [(run, out, here)]
        return []

    while i < len(text):
        c = text[i]
        if words[:1] == ["[["] and not text.startswith("]]", i) and c in "<>&|()":
            i += 1  # inside [[ ]] these compare
        elif c == "\\":
            if text[i + 1:i + 2] != "\n":
                word = (word or "") + text[i + 1:i + 2]
            i += 2
        elif c == "'":
            end = text.find("'", i + 1)
            end = len(text) if end < 0 else end
            word, i = (word or "") + text[i + 1:end], end + 1
        elif c == '"':
            word, i = word or "", i + 1
            while i < len(text) and text[i] != '"':
                if text[i] == "\\":
                    word, i = word + text[i + 1:i + 2], i + 2
                elif text[i] == "$":
                    value, i, inner = variable(text, i, env)
                    word += value
                    if inner:
                        yield from wiki_writes(inner, here)
                else:
                    word, i = word + text[i], i + 1
            i += 1
        elif c == "$":
            value, i, inner = variable(text, i, env)
            word = (word or "") + value
            if inner:
                yield from wiki_writes(inner, here)
        elif c == "`":
            end = text.find("`", i + 1)
            word, i = (word or "") + UNKNOWN, len(text) if end < 0 else end + 1
        elif c == "#" and word is None:
            end = text.find("\n", i)
            i = len(text) if end < 0 else end
        elif c in "<>" or text.startswith("&>", i):
            if word is not None and word.isdigit():
                word = None
            end_word()
            m = re.compile(r"&?>>?\|?|<{1,3}").match(text, i)
            i = m.end()
            if text[i:i + 1] == "&":
                i = re.compile(r"&[\d-]*").match(text, i).end()
            elif text[i:i + 1] == "(":
                i = closing(text, i)
            else:
                redirect = ">" in m[0]
        elif text.startswith("((", i) and word is None and not words:
            i = closing(text, i)
        elif c in ";&|\n":
            yield from end_command()
            i += 1
        elif c == "(":
            yield from end_command()
            stack.append((here, dict(env)))
            i += 1
        elif c == ")":
            yield from end_command()
            if stack:
                here, env = stack.pop()
            i += 1
        elif c.isspace():
            end_word()
            i += 1
        else:
            word, i = (word or "") + c, i + 1
    yield from end_command()


def place(path, here):
    """The absolute path a write names, or None when it cannot be known."""
    path = os.path.expanduser(path)
    if path.startswith(UNKNOWN) or (here is None and not os.path.isabs(path)):
        return None
    return os.path.normpath(path if os.path.isabs(path) else os.path.join(here, path))


# --- wiki ---------------------------------------------------------------------

def in_wiki(path):
    path = os.path.realpath(path) if os.path.exists(path) else os.path.normpath(path)
    real_wiki = os.path.realpath(WIKI)
    inside = path == real_wiki or path.startswith(real_wiki + os.sep)
    return inside and not path.startswith(os.path.realpath(WIKI_WORKTREES) + os.sep)


def in_any_wiki(path):
    wt = os.path.join(HOME, ".wiki-workspaces")
    path = os.path.normpath(path)
    return path == WIKI or path.startswith(WIKI + os.sep) or path.startswith(wt + os.sep)


def root_only(path):
    """agenda.md and _unfiled/ exist only in the root, so the wiki's AGENTS.md has them edited there."""
    path = os.path.normpath(path)
    return path == os.path.join(WIKI, "agenda.md") or path.startswith(os.path.join(WIKI, "_unfiled") + os.sep)


WIKI_MSG = ("~/wiki is the shared root; edit the wiki only in a workspace under ~/.wiki-workspaces/ "
            "(or a Claude worktree of the vault) and publish with `friday publish`.")

MUTATING_GIT = {"commit", "checkout", "switch", "reset", "rebase", "merge", "cherry-pick", "stash",
                "pull", "add", "rm", "mv", "restore", "am", "revert"}
MUTATING_JJ = {"new", "commit", "ci", "describe", "desc", "squash", "split", "rebase", "abandon",
               "edit", "restore", "absorb", "duplicate", "revert", "backout", "resolve", "undo"}
WRITERS = {"cp", "mv", "rm", "tee", "touch", "mkdir", "ln", "trash"}


def wiki_bash(words, targets, here):
    name, args = program(words)
    if name == "git" and here:
        sub = [a for a in args if not a.startswith("-")]
        if in_any_wiki(here) and sub[:1] == ["branch"] and ("-f" in args or "-M" in args) and "main" in args:
            return "Never move the wiki's local main. " + WIKI_MSG
        if in_any_wiki(here) and sub[:1] == ["push"] and any(a.startswith(("-f", "--force")) or a.startswith("+") for a in args):
            return "Never force-push the wiki; a refused publish means fetch and rebase. " + WIKI_MSG
        if in_wiki(here) and sub[:1] and sub[0] in MUTATING_GIT:
            return WIKI_MSG
    if name == "jj":
        repo, rest = jj_args(args)
        where = place(repo, here) if repo else here
        if where and in_any_wiki(where) and rest[:1] in (["bookmark"], ["b"]) and len(rest) > 2 \
                and rest[1] in ("set", "s", "move", "m") and "main" in rest[2:]:
            return "Never move the wiki's local main. " + WIKI_MSG
        if where and in_wiki(where) and rest[:1] and rest[0] in MUTATING_JJ:
            return WIKI_MSG
    written = list(targets)
    if name in WRITERS or (name == "sed" and any(a.startswith("-i") for a in args)):
        named = [a for a in args if not a.startswith("-")]
        written += named[-1:] if name in ("cp", "mv", "ln") else named
    for target in written:
        path = place(target, here)
        if path and in_wiki(path) and not (root_only(path) and name not in ("rm", "trash", "mv")):
            return WIKI_MSG
    return None


# --- the tools that replace a hand-typed sequence -------------------------------

CODE = os.path.join(HOME, "code")
ADD_VALUES = {"--name", "-r", "--revision", "-m", "--message", "--sparse-patterns"}


def workspace_guard(words, here):
    """A workspace added by hand under ~/code has no install, no local config, no ledger row."""
    name, args = program(words)
    if name != "jj":
        return None
    _, rest = jj_args(args)
    if rest[:2] != ["workspace", "add"] or "--help" in rest or "-h" in rest:
        return None
    named, i = [], 2
    while i < len(rest):
        if rest[i] in ADD_VALUES:
            i += 2
            continue
        if not rest[i].startswith("-"):
            named.append(rest[i])
        i += 1
    path = place(named[0], here) if named else None
    if not path or not path.startswith(CODE + os.sep):
        return None
    parts = os.path.relpath(path, os.path.join(CODE, "workspaces")).split(os.sep)
    repo, slug = parts if len(parts) == 2 and parts[0] != ".." else ("<repo>", "<slug>")
    return (f"Make it with: ws new {slug} --repo {repo} --for \"what it is for\" [--base <rev>]. It adds the "
            "workspace under ~/code/workspaces, copies the local config, trusts the folder, installs and "
            "writes the ledger row. To move this session into a new one, use EnterWorktree instead.")


PR_FIELDS = {"comments", "reviews", "latestReviews", "reviewThreads"}


def prctx_hint(words, command):
    name, args = program(words)
    if name != "gh":
        return None
    reads = False
    if args[:2] == ["pr", "view"]:
        fields = set()
        for i, a in enumerate(args):
            if a == "--json" and i + 1 < len(args):
                fields |= set(args[i + 1].split(","))
            elif a.startswith("--json="):
                fields |= set(a.split("=", 1)[1].split(","))
        reads = bool(fields & PR_FIELDS) or "--comments" in args or "-c" in args
    elif args[:1] == ["api"]:
        if "graphql" in args:
            reads = "reviewThreads" in command and "mutation" not in command
        else:
            sends = any(a in ("-X", "--method", "-f", "-F", "--field", "--raw-field", "--input")
                        or a.startswith(("-X", "--method=", "--input=")) for a in args)
            reads = not sends and any(
                re.search(r"(^|/)repos/[^/]+/[^/]+/(pulls|issues)/[^/]+/(comments|reviews)\b", a) for a in args)
    if not reads:
        return None
    return ("`prctx [number|url|branch] [--repo owner/name]` reads a pull request's state, checks, unresolved "
            "threads, reviews and comments in one call (--json for a script, --since review for what is new). "
            "Use it for the next read of this kind.")


# --- entry points -------------------------------------------------------------

def block(msg):
    print(msg, file=sys.stderr)
    sys.exit(2)


def ask(msg):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": "ask",
        "permissionDecisionReason": msg,
    }}))
    sys.exit(0)


def hint(msg):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "additionalContext": msg,
    }}))


def pre(payload):
    tool = payload.get("tool_name")
    inp = payload.get("tool_input") or {}
    cwd = payload.get("cwd") or os.getcwd()
    if tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        path = inp.get("file_path") or inp.get("notebook_path") or ""
        if path and in_wiki(resolve(path, cwd)) and not root_only(resolve(path, cwd)):
            block(WIKI_MSG)
        return
    if tool != "Bash":
        return
    command = inp.get("command", "")
    hints = []
    for words, targets, here in wiki_writes(command, cwd):
        msg = wiki_bash(words, targets, here) or workspace_guard(words, here)
        if msg:
            block(msg)
        hints.append(prctx_hint(words, command))
    pairs = run_dirs(command, cwd)
    asks = []
    for seg, here in pairs:
        for check in (lambda: abandon_guard(seg, here), lambda: pr_gate(seg, here, command)):
            msg = check()
            if msg:
                block(msg)
        for check in (lambda: sql_guard(seg, here, command), lambda: approve_via_api(seg)):
            msg = check()
            if msg:
                asks.append(msg)
    if asks:
        ask(" ".join(asks))
    if any(hints):
        hint(next(h for h in hints if h))


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "stop":  # sessions started before the Stop hook was removed may still call it
        return
    if mode != "pre":
        print(__doc__)
        sys.exit(2)
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return
    try:
        pre(payload)
    except SystemExit:
        raise
    except Exception as e:  # a broken guard must never break the session
        print(f"rules.py: {e}", file=sys.stderr)


if __name__ == "__main__":
    main()
