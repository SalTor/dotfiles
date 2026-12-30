#!/usr/bin/env python3
"""Tests for checks.py, run as the hooks run it: a payload on stdin, a ledger on disk.

  python3 .claude/hooks/test_checks.py
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "checks.py")


def git_repo(parent, name):
    path = os.path.join(parent, name)
    os.makedirs(path)
    env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
           "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"}
    subprocess.run(["git", "init", "-q", path], check=True, env=env)
    with open(os.path.join(path, "a.ts"), "w") as f:
        f.write("export const a = 1\n")
    subprocess.run(["git", "-C", path, "add", "-A"], check=True, env=env)
    subprocess.run(["git", "-C", path, "commit", "-q", "-m", "init"], check=True, env=env)
    return os.path.realpath(path)


class ChecksHook(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.ledger = os.path.join(self.tmp.name, "ledger.jsonl")
        self.home = git_repo(self.tmp.name, "session-home")
        self.other = git_repo(self.tmp.name, "other-workspace")

    def hook(self, mode, payload):
        r = subprocess.run(
            [sys.executable, HOOK, mode], input=json.dumps(payload), text=True,
            capture_output=True, env={**os.environ, "CHECKS_LEDGER": self.ledger},
        )
        self.assertEqual(r.stderr, "")
        return r.stdout

    def edit(self, repo):
        path = os.path.join(repo, "a.ts")
        with open(path, "a") as f:
            f.write("export const b = 2\n")
        self.hook("post", {"session_id": "s1", "cwd": self.home, "tool_name": "Edit",
                           "tool_input": {"file_path": path}})

    def bash(self, command):
        self.hook("post", {"session_id": "s1", "cwd": self.home, "tool_name": "Bash",
                           "tool_input": {"command": command},
                           "tool_response": {"stdout": "ok", "stderr": ""}})

    def stop(self):
        return self.hook("stop", {"session_id": "s1", "cwd": self.home})

    def passes(self):
        if not os.path.exists(self.ledger):
            return []
        with open(self.ledger) as f:
            rows = [json.loads(line) for line in f if line.strip()]
        return [(r["repo"], r["kind"]) for r in rows if r["type"] == "pass"]

    def test_check_in_the_session_folder_clears_an_edit_there(self):
        self.edit(self.home)
        self.bash("pnpm lint")
        self.assertEqual(self.stop(), "")

    def test_check_run_in_a_subshell_of_another_workspace_is_filed_there(self):
        self.edit(self.other)
        self.bash(f"(cd {self.other} && pnpm lint)")
        self.assertEqual(self.passes(), [(self.other, "lint")])
        self.assertEqual(self.stop(), "")

    def test_check_after_a_plain_cd_to_another_workspace_is_filed_there(self):
        self.edit(self.other)
        self.bash(f"cd {self.other} && pnpm typecheck 2>&1 | tail -5")
        self.assertEqual(self.passes(), [(self.other, "typecheck")])
        self.assertEqual(self.stop(), "")

    def test_check_after_a_closed_subshell_is_filed_in_the_session_folder(self):
        self.edit(self.other)
        self.bash(f"(cd {self.other} && ls); pnpm lint")
        self.assertEqual(self.passes(), [(self.home, "lint")])
        self.assertIn("other-workspace", self.stop())

    def test_each_check_in_one_command_is_filed_where_it_ran(self):
        self.bash(f"pnpm lint && (cd {self.other} && pnpm test)")
        self.assertEqual(sorted(self.passes()), sorted([(self.home, "lint"), (self.other, "test")]))

    def test_same_check_in_several_workspaces_is_filed_in_each(self):
        third = git_repo(self.tmp.name, "third-workspace")
        self.edit(self.other)
        self.edit(third)
        self.bash(f"(cd {self.other} && pnpm lint); (cd {third} && pnpm lint)")
        self.assertEqual(sorted(self.passes()), sorted([(self.other, "lint"), (third, "lint")]))
        self.assertEqual(self.stop(), "")

    def test_cd_relative_to_the_session_folder(self):
        self.edit(self.other)
        self.bash("cd ../other-workspace && pnpm lint")
        self.assertEqual(self.passes(), [(self.other, "lint")])

    def script(self, repo, **scripts):
        with open(os.path.join(repo, "package.json"), "w") as f:
            json.dump({"scripts": scripts}, f)

    def test_a_package_script_counts_as_what_it_runs(self):
        self.script(self.home, check="tsc --noEmit", verify="pnpm check && vitest run", dev="vite")
        for command, kinds in [
            ("pnpm check", ["typecheck"]),
            ("pnpm run verify 2>&1 | tail -5", ["test", "typecheck"]),
            (f"cd / && pnpm -C {self.home} check", ["typecheck"]),
            ("pnpm dev", []),
            ("pnpm install", []),
        ]:
            with self.subTest(command):
                if os.path.exists(self.ledger):
                    os.remove(self.ledger)
                self.bash("true && " + command)
                self.assertEqual(sorted(kind for _, kind in self.passes()), kinds)

    def test_moving_trunk_onto_checked_code_keeps_it_checked(self):
        def git(*args):
            subprocess.run(["git", "-C", self.home, *args], check=True, capture_output=True,
                           env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
                                "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"})
        git("update-ref", "refs/remotes/origin/main", "HEAD")
        git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
        self.edit(self.home)
        self.bash("pnpm lint")
        git("commit", "-qam", "work")
        git("update-ref", "refs/remotes/origin/main", "HEAD")  # what a push does
        self.assertEqual(self.stop(), "")
        with open(os.path.join(self.home, "a.ts"), "a") as f:
            f.write("export const c = 3\n")
        self.assertIn("lint", self.stop())



if __name__ == "__main__":
    unittest.main()
