#!/usr/bin/env python3
"""Ledger of passing checks (tests, typecheck, lint), keyed by the content checked.

Hook use (stdin is the Claude Code hook payload):
  checks.py post   PostToolUse on Bash: record a passing check.
                   PostToolUse on Edit|Write|MultiEdit|NotebookEdit: note the session edited code.
  checks.py stop   Stop: if this session edited code and the current content has
                   not passed the checks it passed before, block once and say which.
By hand:
  checks.py status [dir]   checks that passed on the current content of dir's repo

The key is a hash of the repo's code files as they are on disk, so any code edit
makes the content unchecked, and moving trunk or a commit does not.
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


def run(cmd, cwd):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def repo_root(cwd):
    """(root, the command that lists its files), or (None, None) outside a repo."""
    root = run(["jj", "workspace", "root"], cwd)
    if root:
        return root.strip(), ["jj", "file", "list"]
    root = run(["git", "rev-parse", "--show-toplevel"], cwd)
    if root:
        return root.strip(), ["git", "ls-files", "--cached", "--others", "--exclude-standard"]
    return None, None


def repo_key(cwd):
    """(repo root, content key) or (None, None) outside a repo."""
    root, listing = repo_root(cwd)
    listed = run(listing, root) if root else None
    if listed is None:
        return root, None
    digest = hashlib.sha256()
    for path in sorted(set(listed.splitlines())):
        if not CODE_FILE.search(path):
            continue
        try:
            with open(os.path.join(root, path), "rb") as f:
                content = hashlib.sha256(f.read()).hexdigest()
        except OSError:  # deleted, or a link to nowhere
            continue
        digest.update(f"{path}\0{content}\n".encode())
    return root, digest.hexdigest()[:16]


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


SCRIPT = re.compile(
    r"\b(?:pnpm|npm|yarn|bun)(?:\s+(?:-C|--dir|--prefix)[ =](\S+))?(?:\s+run)?\s+([\w][\w:.-]*)"
)


def script_kinds(name, folder, depth=0):
    """The checks a package.json script runs, following scripts that call scripts."""
    while not os.path.isfile(os.path.join(folder, "package.json")):
        up = os.path.dirname(folder)
        if up == folder:
            return []
        folder = up
    try:
        with open(os.path.join(folder, "package.json")) as f:
            text = json.load(f)["scripts"][name]
    except (OSError, ValueError, KeyError, TypeError):
        return []
    if not isinstance(text, str) or depth > 4:
        return []
    kinds = [kind for kind, rx in KINDS if rx.search(text)]
    for called in SCRIPT.finditer(text):
        kinds += script_kinds(called.group(2), folder, depth + 1)
    return kinds


CD = re.compile(r"""(?:^|[;&|(\n])\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|()]+))""")


def check_dirs(command, cwd):
    """{kind: [each directory the check ran in]}, following `cd` and `( … )` in the command.

    The payload's cwd is the session's folder: a check run as `(cd other && pnpm lint)`
    ran in `other`, and that is the repo whose content it checked.
    """
    cds = {m.start(): m for m in CD.finditer(command)}
    matches = sorted((m.start(), kind) for kind, rx in KINDS for m in rx.finditer(command))
    scripts = {m.start(): m for m in SCRIPT.finditer(command)}
    dirs, stack, here = {}, [], cwd

    def ran(kind, where):
        seen = dirs.setdefault(kind, [])
        if where not in seen:
            seen.append(where)

    for i, ch in enumerate(command):
        while matches and matches[0][0] == i:
            ran(matches.pop(0)[1], here)
        if i in scripts:
            folder, name = scripts[i].groups()
            where = here
            if folder:
                named = os.path.expandvars(os.path.expanduser(folder.strip("\"'")))
                where = os.path.normpath(os.path.join(here, named))
            for kind in script_kinds(name, where):
                ran(kind, where)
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
        if "--help" in command:
            return
        dirs = check_dirs(command, cwd)
        if not dirs:
            return
        response = payload.get("tool_response")
        if isinstance(response, dict) and response.get("interrupted"):
            return
        if FAILED_OUTPUT.search(output_of(response)):
            return
        filed = set()
        for kind, folders in dirs.items():
            for where in folders:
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
        root, _ = repo_root(os.path.dirname(path) or cwd)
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
        print("not in a repo")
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
