#!/usr/bin/env python3
"""Ledger of passing checks (tests, typecheck, lint), keyed by the content checked.

Hook use (stdin is the Claude Code hook payload):
  checks.py post   PostToolUse on Bash: record a passing check.
                   PostToolUse on Edit|Write|MultiEdit|NotebookEdit: note the session edited code.
  checks.py stop   Stop: if this session edited code and the current content has
                   not passed the checks it passed before, block once and say which.
By hand:
  checks.py status [dir]   checks that passed on the current content of dir's repo

The key is the base commit (where the work leaves trunk) plus a hash of the diff
from it, so any edit or a rebase onto a new trunk makes the content unchecked.
The ledger is $CHECKS_LEDGER, default ~/.local/state/checks-ledger.jsonl.
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import time

LEDGER = os.path.expanduser(
    os.environ.get("CHECKS_LEDGER", "~/.local/state/checks-ledger.jsonl")
)

KINDS = [
    ("test", re.compile(r"\b(pnpm|npm|yarn|bun)\s+(run\s+)?test\b|\bvitest\b|\bjest\b|\bpytest\b|\bgo\s+test\b|\bcargo\s+test\b|\bplaywright\s+test\b|\btest:playwright\b")),
    ("typecheck", re.compile(r"\btypecheck\b|\btsc\b|\bmypy\b|\bpyright\b")),
    ("lint", re.compile(r"\b(pnpm|npm|yarn|bun)\s+(run\s+)?lint\b(?!:fix)|\boxlint\b|\beslint\b|\bruff\s+check\b|\bgolangci-lint\b")),
]
# A check piped into `tail` or `rg` exits 0 even when it fails; these catch that.
FAILED_OUTPUT = re.compile(
    r"\b\d+ failed\b|Tests? Files?\s+.*\bfailed\b|\berror TS\d+|Found \d+ errors?|\b\d+ errors?\b.*\bwarnings?\b|^FAIL\b|ELIFECYCLE|Command failed",
    re.M,
)
CODE_FILE = re.compile(r"\.(tsx?|jsx?|mjs|cjs|py|go|rs|rb|java|kt|swift|css|graphql|sql)$")


def code_only(diff):
    """The diff's sections (and untracked paths) for code files only, so docs edits keep the key."""
    parts = re.split(r"(?m)^(?=diff --git )", diff)
    kept = []
    for part in parts:
        m = re.match(r"diff --git a/(\S+)", part)
        path = m.group(1) if m else part.strip()
        if CODE_FILE.search(path):
            kept.append(part)
    return "".join(kept)


def run(cmd, cwd):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def repo_key(cwd):
    """(repo root, content key) or (None, None) outside a repo."""
    root = run(["jj", "workspace", "root"], cwd)
    if root:
        root = root.strip()
        base = run(["jj", "log", "--no-graph", "-r", "heads(::@ & ::trunk())", "-T", "commit_id"], root)
        diff = run(["jj", "diff", "--git", "--from", base.strip(), "--to", "@"], root) if base else None
    else:
        root = run(["git", "rev-parse", "--show-toplevel"], cwd)
        if not root:
            return None, None
        root = root.strip()
        upstream = run(["git", "rev-parse", "--abbrev-ref", "origin/HEAD"], root)
        base = run(["git", "merge-base", "HEAD", (upstream or "HEAD").strip()], root)
        diff = run(["git", "diff", "--binary", base.strip()], root) if base else None
        untracked = run(["git", "ls-files", "--others", "--exclude-standard"], root) or ""
        diff = None if diff is None else diff + untracked
    if base is None or diff is None:
        return root, None
    digest = hashlib.sha256(code_only(diff).encode()).hexdigest()[:16]
    return root, f"{base.strip()[:12]}:{digest}"


def entries():
    try:
        with open(LEDGER) as f:
            return [json.loads(l) for l in f if l.strip()]
    except FileNotFoundError:
        return []


def append(entry):
    os.makedirs(os.path.dirname(LEDGER), exist_ok=True)
    with open(LEDGER, "a") as f:
        f.write(json.dumps(entry) + "\n")


def kinds_of(command):
    return [k for k, rx in KINDS if rx.search(command)]


CD = re.compile(r"""(?:^|[;&|(\n])\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|()]+))""")


def check_dirs(command, cwd):
    """{kind: [each directory the check ran in]}, following `cd` and `( … )` in the command.

    The payload's cwd is the session's folder: a check run as `(cd other && pnpm lint)`
    ran in `other`, and that is the repo whose content it checked.
    """
    cds = {m.start(): m for m in CD.finditer(command)}
    matches = sorted((m.start(), kind) for kind, rx in KINDS for m in rx.finditer(command))
    dirs, stack, here = {}, [], cwd
    for i, ch in enumerate(command):
        while matches and matches[0][0] == i:
            seen = dirs.setdefault(matches.pop(0)[1], [])
            if here not in seen:
                seen.append(here)
        m = cds.get(i)
        # the cd match starts at its separator, which may itself be the `(` handled below
        if ch == "(":
            stack.append(here)
        elif ch == ")" and stack:
            here = stack.pop()
        if m:
            target = os.path.expandvars(os.path.expanduser(m.group(1) or m.group(2) or m.group(3)))
            here = os.path.normpath(os.path.join(here, target))
    return dirs


def output_of(response):
    if isinstance(response, dict):
        return "\n".join(str(response.get(k, "")) for k in ("stdout", "stderr", "output"))
    return str(response or "")


def post(payload):
    tool = payload.get("tool_name")
    cwd = payload.get("cwd") or os.getcwd()
    inp = payload.get("tool_input") or {}
    if tool == "Bash":
        command = inp.get("command", "")
        kinds = kinds_of(command)
        if not kinds or "--help" in command:
            return
        response = payload.get("tool_response")
        if isinstance(response, dict) and response.get("interrupted"):
            return
        if FAILED_OUTPUT.search(output_of(response)):
            return
        dirs = check_dirs(command, cwd)
        filed = set()
        for kind in kinds:
            for where in dirs.get(kind, [cwd]):
                root, key = repo_key(where if os.path.isdir(where) else cwd)
                if not key or (root, kind) in filed:
                    continue
                filed.add((root, kind))
                append({"type": "pass", "repo": root, "key": key, "kind": kind,
                        "command": command[:300], "session": payload.get("session_id"),
                        "time": int(time.time())})
    elif tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        path = inp.get("file_path") or inp.get("notebook_path") or ""
        if not CODE_FILE.search(path):
            return
        root, _ = repo_key(os.path.dirname(path) or cwd)
        if root:
            append({"type": "edit", "repo": root, "path": path,
                    "session": payload.get("session_id"), "time": int(time.time())})


def stop(payload):
    if payload.get("stop_hook_active"):
        return
    session = payload.get("session_id")
    mine = [e for e in entries() if e.get("session") == session]
    repos = {e["repo"] for e in mine if e["type"] == "edit"}
    problems = []
    for repo in sorted(repos):
        last_edit = max(e["time"] for e in mine if e["type"] == "edit" and e["repo"] == repo)
        _, key = repo_key(repo)
        if not key:
            continue
        passed_now = {e["kind"] for e in entries() if e["type"] == "pass" and e["repo"] == repo and e["key"] == key}
        ran_before = {e["kind"] for e in mine if e["type"] == "pass" and e["repo"] == repo}
        missing = sorted(ran_before - passed_now)
        if missing:
            problems.append(f"{repo}: code changed after the last passing {', '.join(missing)}")
        elif not passed_now and not ran_before:
            edited_after = [e for e in mine if e["type"] == "edit" and e["repo"] == repo and e["time"] >= last_edit]
            if edited_after:
                problems.append(f"{repo}: code was edited and no test, typecheck or lint has passed on it")
    if problems:
        print(json.dumps({
            "decision": "block",
            "reason": "Checks ledger: " + "; ".join(problems)
            + ". Run the checks that apply, or say in your reply that they were not run and why.",
        }))


def status(path):
    root, key = repo_key(path)
    if not key:
        print("not in a repo, or no base found")
        return
    passed = [e for e in entries() if e["type"] == "pass" and e["repo"] == root and e["key"] == key]
    print(f"{root}  content {key}")
    if not passed:
        print("  nothing has passed on this content")
    for kind in sorted({e["kind"] for e in passed}):
        last = max((e for e in passed if e["kind"] == kind), key=lambda e: e["time"])
        when = time.strftime("%Y-%m-%d %H:%M", time.localtime(last["time"]))
        print(f"  {kind:<10} {when}  {last['command'][:100]}")


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "status":
        status(sys.argv[2] if len(sys.argv) > 2 else os.getcwd())
        return
    if mode not in ("post", "stop"):
        print(__doc__)
        sys.exit(2)
    try:
        payload = json.load(sys.stdin)
    except json.JSONDecodeError:
        return
    if os.environ.get("CHECKS_DEBUG"):
        with open(os.path.expanduser("~/.local/state/checks-payloads.jsonl"), "a") as f:
            f.write(json.dumps({"mode": mode, "payload": payload})[:5000] + "\n")
    try:
        (post if mode == "post" else stop)(payload)
    except Exception as e:  # a broken ledger must never break the session
        print(f"checks.py: {e}", file=sys.stderr)


if __name__ == "__main__":
    main()
