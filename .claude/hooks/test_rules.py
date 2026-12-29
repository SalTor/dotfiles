#!/usr/bin/env python3
"""Tests for rules.py, run as the hooks run it: a payload on stdin, a fake HOME on disk.

  python3 .claude/hooks/test_rules.py
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
HOOK = os.path.join(HERE, "rules.py")
REAL_LEDGER = os.path.join(os.path.expanduser("~"), "dotfiles", ".agents", "skills", "review", "ledger.py")


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = os.path.realpath(tmp.name)
        self.env = {**os.environ, "HOME": self.home, "JJ_USER": "t", "JJ_EMAIL": "t@example.com",
                    "REVIEW_LEDGER": os.path.join(self.home, "ledger.jsonl")}
        # the real jj config makes commits by anyone else immutable, which moves @ off them
        for name in ("JJ_CONFIG", "XDG_CONFIG_HOME"):
            self.env.pop(name, None)
        os.makedirs(os.path.join(self.home, "wiki", ".claude", "worktrees", "wt"))

    def hook(self, mode, payload):
        r = subprocess.run([sys.executable, HOOK, mode], input=json.dumps(payload), text=True,
                           capture_output=True, env=self.env)
        return r.returncode, r.stdout, r.stderr

    def bash(self, command, cwd=None):
        return self.hook("pre", {"tool_name": "Bash", "tool_input": {"command": command},
                                 "cwd": cwd or self.home})

    def assertBlocked(self, result, needle=""):
        code, _, err = result
        self.assertEqual(code, 2, err)
        self.assertIn(needle, err)

    def assertAsks(self, result):
        code, out, err = result
        self.assertEqual(code, 0, err)
        self.assertEqual(json.loads(out)["hookSpecificOutput"]["permissionDecision"], "ask")

    def assertAllowed(self, result):
        code, out, err = result
        self.assertEqual((code, out), (0, ""), err)

    def jj(self, *args, cwd):
        subprocess.run(["jj", *args], cwd=cwd, env=self.env, check=True, capture_output=True)

    def repo(self, name):
        path = os.path.join(self.home, name)
        os.makedirs(path)
        self.jj("git", "init", cwd=path)
        return path


class Sql(Base):
    def test_insert_asks(self):
        self.assertAsks(self.bash('psql "postgresql://h:5439/db" -c "insert into t values (1)"'))

    def test_ddl_in_mysql_asks(self):
        self.assertAsks(self.bash("mysql --host h --port 1 db -e 'DROP TABLE users'"))

    def test_sql_file_read(self):
        path = os.path.join(self.home, "q.sql")
        with open(path, "w") as f:
            f.write("update orders set x = 1;")
        self.assertAsks(self.bash(f'psql "postgresql://h/db" -f {path}'))

    def test_select_passes(self):
        self.assertAllowed(self.bash('psql "postgresql://h/db" --csv -c "select truncate(price, 2), updated_at from t limit 5" > out.csv'))

    def test_other_programs_ignored(self):
        self.assertAllowed(self.bash("echo 'delete from t'"))


class Approve(Base):
    def test_api_approve_asks(self):
        self.assertAsks(self.bash("gh api repos/o/r/pulls/1/reviews -f event=APPROVE"))

    def test_api_comment_review_passes(self):
        self.assertAllowed(self.bash("gh api repos/o/r/pulls/1/reviews -f event=COMMENT -f body=ok"))


class Wiki(Base):
    def edit(self, path):
        return self.hook("pre", {"tool_name": "Edit", "tool_input": {"file_path": path}, "cwd": self.home})

    def test_edit_in_wiki_blocks(self):
        self.assertBlocked(self.edit(os.path.join(self.home, "wiki", "index.md")), "wiki-workspaces")

    def test_edit_in_vault_worktree_passes(self):
        self.assertAllowed(self.edit(os.path.join(self.home, "wiki", ".claude", "worktrees", "wt", "index.md")))

    def test_edit_in_workspace_passes(self):
        self.assertAllowed(self.edit(os.path.join(self.home, ".wiki-workspaces", "x", "index.md")))

    def test_redirect_into_wiki_blocks(self):
        self.assertBlocked(self.bash("echo hi > ~/wiki/log.md"))

    def test_sed_in_place_blocks(self):
        self.assertBlocked(self.bash("cd ~/wiki && sed -i '' s/a/b/ log.md"))

    def test_git_commit_in_wiki_root_blocks(self):
        self.assertBlocked(self.bash("git commit -m x", cwd=os.path.join(self.home, "wiki")))

    def test_moving_main_in_workspace_blocks(self):
        ws = os.path.join(self.home, ".wiki-workspaces", "x")
        os.makedirs(ws)
        self.assertBlocked(self.bash("jj bookmark set main -r @", cwd=ws), "main")

    def test_reads_pass(self):
        self.assertAllowed(self.bash("cd ~/wiki && grep -r foo . > /tmp/out.txt"))

    def at_root(self, command):
        return self.bash(command, cwd=os.path.join(self.home, "wiki"))

    def test_writes_that_land_elsewhere_pass(self):
        for command in (
            "D=/tmp/x; mkdir -p $D && echo hi > $D/out.txt",
            'D=/tmp/x\nR="$D/runs"\ncat a > "$R/out.txt" 2>&1',
            "D=/tmp/x; cd $D && echo hi > out.txt",
            "cd /tmp/x\necho hi > out.txt\ncd ~/wiki",
            "cd /tmp/x && echo hi > out.txt; (cd ~/wiki && ls)",
            "cd /tmp/x && sed -i '' s/a/b/ notes.py",
            'cd "$(mktemp -d)" && echo hi > out.txt',
            "echo hi > $NOPE_X/out.txt",
            "for q in a b; do sh x.sh > $q/result.csv; done",
            "[[ $a > $b ]] && echo later",
            "ls 2>&1 >/dev/null; ls 2>/dev/null &>/dev/null",
            "echo 'a > b' \"c > d\" # e > f",
            "cat > /tmp/x <<'EOF'\na > b\nEOF",
        ):
            with self.subTest(command):
                self.assertAllowed(self.at_root(command))

    def test_writes_that_land_in_the_root_block(self):
        for command in (
            "echo hi > out.txt",
            "echo hi > notes/$NOPE_X.md",
            "D=~/wiki; echo hi > $D/log.md",
            'D="$HOME/wiki"; cd $D && echo hi > log.md',
            'echo hi > "$HOME/wiki/log.md"',
            "cd /tmp\ncd ~/wiki\necho hi >> log.md",
            "(cd /tmp && ls); echo hi > log.md",
            "echo $(echo hi > log.md)",
            "for f in a; do touch log.md; done",
            "ls &> log.md",
        ):
            with self.subTest(command):
                self.assertBlocked(self.at_root(command))

    def test_root_only_files_are_edited_in_place(self):
        for name in ("agenda.md", "_unfiled/draft.md"):
            self.assertAllowed(self.edit(os.path.join(self.home, "wiki", name)))
            self.assertAllowed(self.at_root(f"echo hi >> {name}"))
            self.assertBlocked(self.at_root(f"rm {name}"))
        self.assertBlocked(self.edit(os.path.join(self.home, "wiki", "sub", "agenda.md")))

    def test_quoted_arrow_in_body_passes(self):
        self.assertAllowed(self.bash("friday log CT-1 'a > b'", cwd=os.path.join(self.home, "wiki")))


class Tools(Base):
    def test_workspace_by_hand_blocks(self):
        for command in ("jj workspace add --name fix -r 'trunk()' ~/code/workspaces/shop/fix",
                        "cd ~/code/shop && jj workspace add ../workspaces/shop/fix",
                        "jj -R ~/code/shop workspace add ~/code/workspaces/shop/fix --name fix"):
            self.assertBlocked(self.bash(command), "ws new fix --repo shop")
        self.assertBlocked(self.bash("jj workspace add ~/code/shop-fix"), "ws new <slug>")

    def test_other_workspaces_pass(self):
        self.assertAllowed(self.bash("jj workspace add --name x -r main@origin ~/.wiki-workspaces/x"))
        self.assertAllowed(self.bash("jj workspace add --help"))
        self.assertAllowed(self.bash("jj workspace list", cwd=self.home))
        self.assertAllowed(self.bash("friday log CT-1 'jj workspace add ~/code/workspaces/a/b'"))

    def assertHints(self, command):
        code, out, err = self.bash(command)
        self.assertEqual(code, 0, err)
        said = json.loads(out)["hookSpecificOutput"]
        self.assertIn("prctx", said["additionalContext"])
        self.assertNotIn("permissionDecision", said)

    def test_reading_feedback_hints(self):
        self.assertHints("gh pr view 12 --repo a/b --json title,reviews,comments")
        self.assertHints("gh pr view 12 --comments")
        self.assertHints("gh api repos/a/b/pulls/12/comments --paginate | jq .")
        self.assertHints("gh api graphql -f query='{ repository { pullRequest { reviewThreads { nodes { id } } } } }'")

    def test_other_gh_passes_silently(self):
        for command in ("gh pr view 12 --json headRefOid -q .headRefOid", "gh pr checks 12",
                        "gh api repos/a/b/pulls/12/comments -f body=hi",
                        "gh api graphql -f query='mutation { resolveReviewThread { thread { id } } } # reviewThreads'",
                        "prctx 12"):
            self.assertAllowed(self.bash(command))


@unittest.skipUnless(shutil.which("jj"), "jj not installed")
class Abandon(Base):
    def test_bookmarked_descendant_blocks(self):
        r = self.repo("r")
        self.jj("new", "-m", "base", cwd=r)
        self.jj("new", "-m", "top", cwd=r)
        self.jj("bookmark", "create", "feat", "-r", "@", cwd=r)
        self.assertBlocked(self.bash("jj abandon @-", cwd=r), "feat")

    def test_unbookmarked_scratch_passes(self):
        r = self.repo("r")
        self.jj("new", "-m", "scratch", cwd=r)
        self.assertAllowed(self.bash("jj abandon @", cwd=r))

    def test_repository_flag_followed(self):
        r = self.repo("r")
        self.jj("bookmark", "create", "keep", "-r", "@", cwd=r)
        self.assertBlocked(self.bash(f"jj -R {r} abandon @"), "keep")


@unittest.skipUnless(shutil.which("jj") and os.path.isfile(REAL_LEDGER), "jj or ledger.py missing")
class PrGate(Base):
    def setUp(self):
        super().setUp()
        dest = os.path.join(self.home, "dotfiles", ".agents", "skills", "review")
        os.makedirs(dest)
        shutil.copy(REAL_LEDGER, dest)
        self.r = self.repo("r")
        with open(os.path.join(self.r, "a.txt"), "w") as f:
            f.write("a\n")
        self.jj("commit", "-m", "x: add a", cwd=self.r)

    def test_unreviewed_head_blocks(self):
        self.assertBlocked(self.bash("gh pr create --title 'x' --body 'b'", cwd=self.r), "Not reviewed")

    def test_draft_passes(self):
        self.assertAllowed(self.bash("gh pr create --draft --title 'x' --body 'b'", cwd=self.r))

    def test_skip_phrase_passes(self):
        self.assertAllowed(self.bash("gh pr create --title x --body 'Not reviewed before opening.'", cwd=self.r))

    def test_reviewed_head_passes(self):
        subprocess.run([sys.executable, os.path.join(self.home, "dotfiles", ".agents", "skills", "review", "ledger.py"),
                        "record", "@-", "--lenses", "generalist"], cwd=self.r, env=self.env, check=True,
                       capture_output=True)
        self.assertAllowed(self.bash("gh pr create --title x --body b", cwd=self.r))


if __name__ == "__main__":
    unittest.main()
