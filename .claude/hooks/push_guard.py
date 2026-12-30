#!/usr/bin/env python3
"""PreToolUse (Bash): keep a jj push to the files a repo's push gate checks.

A repo's `.claude/hooks/push-gate.sh` typechecks and tests the working copy (@).
`jj git push` can send other commits, so in such a repo this blocks a push unless
every commit it sends has @'s files. Then the gate's verdict is about what is sent.

  python3 push_guard.py      payload on stdin; exit 2 blocks, stderr goes to the model

Shell can hide a push in too many ways to read, so a command that pushes must be
one plain command:

  [cd PATH &&] jj [-R PATH] git push ARGS [2>&1] [| tail ...|head ...]

`jj push` and any other alias of exactly `git push` count as `git push`. Anything
else that pushes (a newline or `;` before it, a wrapper, global flags, a shell
expansion, an alias that runs another program) is blocked with that form to use.
What the push sends comes from jj itself: the same push with --dry-run.
Internal errors let the call through: a broken guard must not break the session.
"""

import json
import os
import re
import shlex
import subprocess
import sys

GATE = os.path.join(".claude", "hooks", "push-gate.sh")
# Programs a `jj util exec` alias may run that push on their own.
PUSHERS = {"jj-spr", "jj-vine", "spr"}
LEAD_CD = re.compile(r"^\s*cd\s+(\"[^\"]*\"|'[^']*'|[^\s;&|]+)\s*&&\s*")
TRAIL = re.compile(r"(\s+2>&1)?(\s*\|\s*(tail|head)(\s+-?\w+)*)?\s*$")
TARGET = re.compile(r"^\s*(bookmark|tag): (\S+) \[(?:add to|move \w+ from \S+ to) ([0-9a-f]+)\]")
FORM = "  [cd PATH &&] jj [-R PATH] git push ARGS [2>&1] [| tail -N]"
NOT_A_PUSH = ("If this command doesn't push, it was read as one because it names jj and a push "
              "word outside a -m/--message/--body/--title value or a quoted heredoc that no "
              "shell in the command could run; write that text with the Write tool, or pass it "
              "in a file (--body-file, `jj describe --stdin`).")
# `<<'E'` up to its closing E: the shell passes this text on without expanding it.
QUOTED_HEREDOC = re.compile(
    r"(?<!<)<<(-)?[ \t]*(['\"])(\w+)\2([^\n]*)\n(?:.*?\n)??(?(1)\t*)\3(?=\n|$)", re.S)
# With one of these in the command, heredoc text may be run.
SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "fish", "ssh", "eval", "source"}
SOURCES = re.compile(r"(?:^|[\n;&|{(])\s*\.\s")
# Values of these options are prose, not commands.
MESSAGE_OPTS = {"-m", "--message", "--body", "--title", "--notes"}


class Block(Exception):
    pass


def jj(args, cwd, check=True):
    r = subprocess.run(["jj", *args], cwd=cwd, capture_output=True, text=True, timeout=60,
                       stdin=subprocess.DEVNULL)
    if check and r.returncode != 0:
        last = r.stderr.strip().splitlines()[-1] if r.stderr.strip() else "no output"
        raise Block(f"Push blocked: the push guard could not run `jj {' '.join(args)}`:\n"
                    f"  {last}\nFix that, then push again.")
    return r


def gated_root(path):
    """The jj workspace root holding `path` if it has a push gate, else None."""
    if not path or not os.path.isdir(path):
        return None
    r = subprocess.run(["jj", "workspace", "root"], cwd=path, capture_output=True, text=True,
                       timeout=10, stdin=subprocess.DEVNULL)
    root = r.stdout.strip()
    return root if r.returncode == 0 and os.path.isfile(os.path.join(root, GATE)) else None


def unquote(word):
    return word[1:-1] if word[:1] in "\"'" and word[-1:] == word[:1] else word


def resolve(path, cwd):
    path = os.path.expanduser(unquote(path))
    return os.path.normpath(path if os.path.isabs(path) else os.path.join(cwd, path))


def aliases(root):
    """{name: expansion} for the jj aliases that push or run another program."""
    r = jj(["config", "list", "aliases"], root, check=False)
    out = {}
    for line in r.stdout.splitlines():
        m = re.match(r"^aliases\.(\S+) = (\[.*\])\s*$", line)
        if not m:
            continue
        try:
            words = json.loads(m.group(2))
        except ValueError:
            continue
        if words[:2] == ["git", "push"] or words[:2] == ["util", "exec"]:
            out[m.group(1)] = words
    return out


def push_words(alias_map):
    words = {"push"} | PUSHERS
    for name, words_ in alias_map.items():
        if words_[:2] == ["git", "push"] or PUSHERS & set(words_):
            words.add(name)
    return words


def command_words(command):
    """Words of the command, leaving out the values of message options."""
    try:
        toks = shlex.split(command, posix=True)
    except ValueError:
        toks = [command]
    kept, skip = [], False
    for t in toks:
        if skip:
            skip = False
            continue
        if t in MESSAGE_OPTS:
            skip = True
            continue
        if any(t.startswith(o + "=") for o in MESSAGE_OPTS if o.startswith("--")):
            continue
        kept.append(t)
    return [os.path.basename(w) for t in kept for w in re.findall(r"[^\s;&|()`'\"{}<>=]+", t)]


def without_written_text(command):
    """The command less the text its quoted heredocs write, unless a shell in it could run that."""
    rest = QUOTED_HEREDOC.sub(r"\4", command)
    return command if SHELLS & set(command_words(rest)) or SOURCES.search(rest) else rest


def mentions_push(command, words):
    found = set(command_words(without_written_text(command)))
    return ("jj" in found and bool(words & found)) or bool(PUSHERS & found)


def candidate_dirs(command, cwd):
    dirs = [cwd]
    path = r"(\"[^\"]*\"|'[^']*'|[^\s;&|()]+)"
    for m in re.finditer(r"(?:\bcd|\bpushd|--repository)[\s=]+" + path + r"|(?<!\S)-R(?:=|\s+)?" + path,
                         command):
        dirs.append(resolve(m.group(1) or m.group(2), cwd))
    return dirs


def plain_push(command, cwd, alias_map):
    """(dir, repo args, push args) of a plain push command; Block otherwise."""
    use_form = ("Push blocked: in a repo with a push gate, run the push as one plain command,"
                " with nothing before it that could move a bookmark or change a file:\n" + FORM
                + "\n" + NOT_A_PUSH)
    text = command.strip()
    if "\n" in text or re.search(r"[$`]", text):
        raise Block(use_form)
    here = cwd
    m = LEAD_CD.match(text)
    if m:
        here = resolve(m.group(1), cwd)
        text = text[m.end():]
    text = TRAIL.sub("", text, count=1)
    try:
        lex = shlex.shlex(text, posix=True, punctuation_chars=";&|()<>")
        lex.whitespace_split = True
        lex.commenters = ""
        toks = list(lex)
    except ValueError:
        raise Block(use_form)
    if (not toks or os.path.basename(toks[0]) != "jj"
            or any(t and set(t) <= set(";&|()<>") for t in toks)):
        raise Block(use_form)
    repo, i = [], 1
    while i < len(toks) and toks[i].startswith("-"):
        t = toks[i]
        if t in ("-R", "--repository") and i + 1 < len(toks):
            repo, i = [t, toks[i + 1]], i + 2
        elif t.startswith("--repository=") or (t.startswith("-R") and len(t) > 2):
            repo, i = [t], i + 1
        else:
            raise Block(use_form + f"\n(`{t}` before the subcommand is not part of that form.)")
    rest = toks[i:]
    if rest[:2] == ["git", "push"]:
        args = rest[2:]
    elif rest[:1] and alias_map.get(rest[0]) == ["git", "push"]:
        args = rest[1:]
    else:
        raise Block(use_form + f"\n(`jj {' '.join(rest[:2])}` pushes in a way the guard can't check.)")
    if repo:
        value = repo[1] if len(repo) == 2 else re.sub(r"^(--repository=|-R=?)", "", repo[0])
        here = resolve(value, here)
    return here, args


def sent_commits(here, args):
    """[(kind, name, commit)] that the push would send, from jj's own --dry-run."""
    args = [a for a in args if a not in ("-q", "--quiet")]
    r = jj(["git", "push", *args, "--dry-run"], here)
    text = r.stdout + r.stderr
    if "Changes to push" not in text and "Nothing changed" not in text:
        raise Block("Push blocked: the push guard could not read what this push sends from "
                    f"`jj git push {' '.join(args)} --dry-run`. Push without options that "
                    "change jj's output.")
    return [m.groups() for m in map(TARGET.match, text.splitlines()) if m]


def guard(command, cwd):
    if "jj" not in command:
        return
    roots = [r for r in (gated_root(d) for d in candidate_dirs(command, cwd)) if r]
    if not roots:
        # The repo may come from a path the guard can't follow from here.
        if mentions_push(command, {"push"}) and (
                re.search(r"[$`]", command) or re.search(r"\bcd\s+-(\s|$)", command)
                or len(re.findall(r"(?:^|[\s;&|(])(?:cd|pushd)\s", command)) > 1):
            raise Block("Push blocked: the push guard can't tell which repo this pushes in. "
                        "Run it as one plain command:\n" + FORM + "\n" + NOT_A_PUSH)
        return
    if re.search(r"--config(?:-file)?[\s=]+['\"]?aliases\.", command):
        raise Block("Push blocked: a jj alias defined on the command line could push in a way "
                    "the push guard can't check. Define it in your jj config instead.")
    alias_map = aliases(roots[0])
    if not mentions_push(command, push_words(alias_map)):
        return
    here, args = plain_push(command, cwd, alias_map)
    if not os.path.isdir(here):
        raise Block(f"Push blocked: the push guard can't tell which repo this pushes in "
                    f"(`{here}` is not a directory). Run it as one plain command:\n" + FORM)
    root = gated_root(here)
    if not root or "--dry-run" in args:
        return
    for kind, name, commit in sent_commits(here, args):
        if jj(["diff", "--summary", "--from", commit, "--to", "@"], here).stdout.strip():
            back = jj(["log", "-r", "@", "--no-graph", "-T",
                       'if(empty && !description, parents.map(|c| c.change_id().short(12))'
                       '.join(" "), change_id.short(12))'], here).stdout.strip()
            raise Block(
                f"Push blocked: this push sends {kind} {name} at {commit[:12]}, whose files differ "
                "from @. The push gate typechecks and tests @, so it would not check what is "
                f"sent.\nRun `jj new {commit[:12]}`, then push again, then run `jj new {back}` "
                "to go back to where you were.")


def main():
    try:
        payload = json.load(sys.stdin)
        if payload.get("tool_name") != "Bash":
            return
        command = (payload.get("tool_input") or {}).get("command", "")
        guard(command, payload.get("cwd") or os.getcwd())
    except Block as b:
        print(b, file=sys.stderr)
        sys.exit(2)
    except Exception:
        return


if __name__ == "__main__":
    main()
