#!/usr/bin/env python3
"""Ledger of reviewed commits, keyed by the content of each commit's diff.

  ledger.py check  <rev>...                     one status line per commit
  ledger.py record <rev>... --lenses a,b [--report PATH] [--verdict V]

A commit's key is `git patch-id --stable` of its diff with no context lines.
It ignores line numbers and whitespace, so a rebase that only shifts lines, or
changes lines next to the change, keeps the key.
Each entry also stores the change id (jj only) and the base, the parent commit.

check prints, per commit:
  reviewed     <rev> same diff reviewed on <date>; base unchanged, or the base moved without touching its files
  stale-base   <rev> same diff reviewed on <date>, but the base changed files it touches: <files>
  edited       <rev> reviewed before as <old commit>, diff changed since
  new          <rev> never reviewed
The ledger is $REVIEW_LEDGER, default ~/.local/state/review-ledger.jsonl.
"""

import json
import os
import subprocess
import sys
from datetime import date

LEDGER = os.path.expanduser(
    os.environ.get("REVIEW_LEDGER", "~/.local/state/review-ledger.jsonl")
)


def run(*cmd, stdin=None):
    r = subprocess.run(cmd, input=stdin, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def is_jj():
    return run("jj", "workspace", "root") is not None


def jj_one(rev, template):
    return run("jj", "log", "--no-graph", "-r", rev, "-T", template)


def info(rev):
    if is_jj():
        commit = jj_one(rev, "commit_id")
        diff = run("jj", "diff", "-r", rev, "--git", "--context", "0")
        files = run("jj", "diff", "-r", rev, "--name-only")
        return {
            "commit": commit,
            "change": jj_one(rev, "change_id"),
            "base": jj_one(f"{rev}-", "commit_id"),
            "diff": diff,
            "files": files.splitlines() if files else [],
        }
    commit = run("git", "rev-parse", rev)
    files = run("git", "diff-tree", "--no-commit-id", "--name-only", "-r", rev)
    return {
        "commit": commit,
        "change": None,
        "base": run("git", "rev-parse", f"{rev}^"),
        "diff": run("git", "show", "--format=", "-U0", rev),
        "files": files.splitlines() if files else [],
    }


def patch_id(diff):
    if not diff:
        return None
    out = run("git", "patch-id", "--stable", stdin=diff + "\n")
    return out.split()[0] if out else None


def base_changes(old, new, files):
    """Files among `files` that differ between two bases; None if unknown."""
    if old == new:
        return []
    if is_jj():
        out = run("jj", "diff", "--from", old, "--to", new, "--name-only", *files)
    else:
        out = run("git", "diff", "--name-only", old, new, "--", *files)
    return None if out is None else out.splitlines()


def entries():
    if not os.path.exists(LEDGER):
        return []
    with open(LEDGER) as f:
        return [json.loads(line) for line in f if line.strip()]


def check(revs):
    ledger = entries()
    for rev in revs:
        i = info(rev)
        pid = patch_id(i["diff"])
        same = [e for e in ledger if pid and e["patch_id"] == pid]
        if same:
            e = same[-1]
            changed = base_changes(e["base"], i["base"], i["files"])
            if changed == []:
                print(f"reviewed   {rev} same diff reviewed on {e['date']} ({e['lenses']})")
            elif changed is None:
                print(f"stale-base {rev} same diff reviewed on {e['date']}; old base {e['base'][:12]} is gone, cannot compare")
            else:
                print(f"stale-base {rev} same diff reviewed on {e['date']}, base since changed: {' '.join(changed)}")
            continue
        older = [e for e in ledger if i["change"] and e.get("change") == i["change"]]
        if older:
            e = older[-1]
            print(f"edited     {rev} reviewed on {e['date']} as {e['commit'][:12]}, diff changed since")
        else:
            print(f"new        {rev} never reviewed")


def record(args):
    revs, opts = [], {}
    it = iter(args)
    for a in it:
        if a.startswith("--"):
            opts[a[2:]] = next(it)
        else:
            revs.append(a)
    os.makedirs(os.path.dirname(LEDGER), exist_ok=True)
    with open(LEDGER, "a") as f:
        for rev in revs:
            i = info(rev)
            pid = patch_id(i["diff"])
            if not pid:
                print(f"skip {rev}: empty diff", file=sys.stderr)
                continue
            f.write(json.dumps({
                "patch_id": pid,
                "change": i["change"],
                "commit": i["commit"],
                "base": i["base"],
                "date": date.today().isoformat(),
                "lenses": opts.get("lenses", ""),
                "verdict": opts.get("verdict", ""),
                "report": opts.get("report", ""),
            }) + "\n")
            print(f"recorded {rev} {pid[:12]}")


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in ("check", "record"):
        print(__doc__)
        sys.exit(2)
    (check if sys.argv[1] == "check" else record)(sys.argv[2:])
