#!/usr/bin/env python3
"""Tests for push_guard.py, run as the hook runs it: a payload on stdin, throwaway jj repos.

  python3 .claude/hooks/test_push_guard.py
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "push_guard.py")
PLAIN = "one plain command"
DIFFER = "differ from @"


class PushGuard(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = os.path.realpath(tmp.name)
        config = os.path.join(self.home, "jj.toml")
        with open(config, "w") as f:
            f.write('[user]\nname = "t"\nemail = "t@example.com"\n'
                    '[aliases]\npush = ["git", "push"]\nup = ["git", "push"]\n'
                    'spr = ["util", "exec", "--", "jj-spr"]\npr = ["util", "exec", "--", "jj-vine"]\n'
                    'back = ["util", "exec", "--", "bash", "-c", "true"]\n')
        # Only this config: a personal immutable_heads would freeze the fixture's commits.
        self.env = {**os.environ, "HOME": self.home, "JJ_CONFIG": config}
        # A (a-mark) <- B (feat) <- @ (empty), with an origin remote nothing is pushed to yet.
        self.repo = self.make_repo("repo", gate=True)

    def jj(self, *args, cwd=None):
        return subprocess.run(["jj", *args], cwd=cwd or self.repo, env=self.env, check=True,
                              capture_output=True, text=True).stdout

    def write(self, name, text, cwd=None):
        with open(os.path.join(cwd or self.repo, name), "w") as f:
            f.write(text)

    def make_repo(self, name, gate):
        path = os.path.join(self.home, name)
        origin = path + "-origin"
        os.makedirs(origin)
        self.jj("git", "init", cwd=origin)
        os.makedirs(os.path.join(path, ".claude", "hooks"))
        self.jj("git", "init", cwd=path)
        self.jj("git", "remote", "add", "origin", origin, cwd=path)
        if gate:
            self.write(".claude/hooks/push-gate.sh", "#!/bin/sh\n", cwd=path)
        self.write("app.ts", "a\n", cwd=path)
        self.jj("describe", "-m", "A", cwd=path)
        self.jj("bookmark", "create", "a-mark", "-r", "@", cwd=path)
        self.jj("new", "-m", "B", cwd=path)
        self.write("app.ts", "b\n", cwd=path)
        self.jj("bookmark", "create", "feat", "-r", "@", cwd=path)
        self.jj("new", cwd=path)
        return path

    def push(self, command, cwd=None):
        payload = {"tool_name": "Bash", "tool_input": {"command": command},
                   "cwd": cwd or self.repo}
        r = subprocess.run([sys.executable, HOOK], input=json.dumps(payload), text=True,
                           capture_output=True, env=self.env)
        return r.returncode, r.stderr

    def assertAllowed(self, command, cwd=None):
        code, err = self.push(command, cwd)
        self.assertEqual(code, 0, err)

    def assertBlocked(self, command, needle, cwd=None):
        code, err = self.push(command, cwd)
        self.assertEqual(code, 2, f"not blocked: {command!r}")
        self.assertIn(needle, err)

    # Plain pushes whose commits have @'s files.

    def test_allows_a_bookmark_on_the_parent_of_an_empty_working_copy(self):
        self.assertAllowed("jj git push -b feat")

    def test_allows_a_change_with_the_same_files_as_the_working_copy(self):
        self.assertAllowed("jj git push -c @-")

    def test_allows_the_push_alias(self):
        self.assertAllowed("jj push -b feat")

    def test_allows_cd_repository_flag_and_trailing_output_filter(self):
        self.assertAllowed(f"cd {self.repo} && jj git push -b feat 2>&1 | tail -5", cwd=self.home)
        self.assertAllowed(f"jj -R {self.repo} git push -b feat", cwd=self.home)

    def test_allows_the_default_push_when_the_working_copy_adds_nothing(self):
        self.jj("git", "push", "-b", "a-mark")
        self.assertAllowed("jj git push")

    def test_allows_a_dry_run_of_an_older_commit(self):
        self.assertAllowed("jj git push -b a-mark --dry-run")

    # Plain pushes that send other files than @'s, as jj's dry run reports them.

    def test_blocks_a_bookmark_on_an_older_commit(self):
        self.assertBlocked("jj git push -b a-mark", DIFFER)

    def change_id(self, rev):
        return self.jj("log", "-r", rev, "--no-graph", "-T", "change_id.short(12)")

    def test_names_the_parent_to_go_back_to_from_an_empty_working_copy(self):
        self.assertBlocked("jj git push -b a-mark", f"`jj new {self.change_id('feat')}` to go back")

    def test_names_the_working_copy_to_go_back_to_when_it_has_changes(self):
        self.write("app.ts", "c\n")
        self.assertBlocked("jj git push -b a-mark", f"`jj new {self.change_id('@')}` to go back")

    def test_names_every_parent_to_go_back_to_from_an_empty_merge(self):
        self.jj("new", "root()", "-m", "S")
        self.write("side.ts", "s\n")
        side = self.change_id("@")
        self.jj("new", "feat", side)
        self.assertBlocked("jj git push -b a-mark",
                           f"`jj new {self.change_id('feat')} {side}` to go back")

    def test_blocks_an_older_commit_reached_through_cd_or_repository_flag(self):
        for command in (f"cd {self.repo} && jj git push -b a-mark",
                        f"jj -R {self.repo} git push -b a-mark",
                        f"jj -R{self.repo} git push -b a-mark",
                        f"jj -R={self.repo} git push -b a-mark",
                        f"jj --repository={self.repo} git push -b a-mark"):
            self.assertBlocked(command, DIFFER, cwd=self.home)

    def test_blocks_when_any_of_several_sent_bookmarks_differs(self):
        self.jj("bookmark", "create", "z-old", "-r", "a-mark")
        self.assertBlocked("jj git push -b feat -b z-old", "z-old")

    def test_blocks_a_glob_matching_an_older_bookmark(self):
        self.assertBlocked("jj git push -b 'a-*'", DIFFER)

    def test_blocks_an_older_change(self):
        self.assertBlocked("jj git push -c a-mark", DIFFER)

    def test_blocks_revisions_holding_a_bookmark_moved_sideways(self):
        self.jj("git", "push", "-b", "a-mark")
        self.jj("new", "root()", "-m", "S")
        self.write("app.ts", "s\n")
        self.jj("bookmark", "set", "a-mark", "-r", "@", "--allow-backwards")
        self.jj("new", "feat")
        self.assertBlocked("jj git push --revision 'a-mark'", DIFFER)

    def test_blocks_a_named_push_of_an_older_commit(self):
        self.assertBlocked("jj git push --named x=a-mark", DIFFER)

    def test_blocks_a_tag_on_an_older_commit(self):
        self.jj("tag", "set", "v1", "-r", "a-mark")
        self.assertBlocked("jj git push -t v1", DIFFER)

    def test_blocks_all(self):
        self.assertBlocked("jj git push --all", DIFFER)

    def test_blocks_the_push_alias_sending_an_older_commit(self):
        self.assertBlocked("jj push -b a-mark", DIFFER)

    def test_blocks_the_default_push_when_the_working_copy_has_edits(self):
        self.jj("git", "push", "-b", "feat")
        self.jj("bookmark", "track", "feat", "--remote", "origin")
        self.jj("new", "feat", "-m", "C")
        self.write("app.ts", "c\n")
        self.jj("bookmark", "set", "feat", "-r", "@")
        self.jj("new")
        self.write("app.ts", "wip\n")
        self.assertBlocked("jj git push", DIFFER)

    def test_blocks_a_quiet_push_of_an_older_commit(self):
        self.assertBlocked("jj git push -b a-mark --quiet", DIFFER)

    def test_blocks_a_push_alias_whose_name_does_not_say_push(self):
        self.assertBlocked("jj up -b a-mark", DIFFER)

    def test_blocks_a_change_jj_cannot_resolve(self):
        self.assertBlocked("jj git push -c nosuchchange", "could not run")

    # Pushes that aren't one plain command.

    def test_blocks_a_command_before_the_push(self):
        self.assertBlocked("jj bookmark set feat -r a-mark && jj git push -b feat", PLAIN)
        self.assertBlocked("jj log -r feat; jj git push -b feat", PLAIN)
        self.assertBlocked("echo wip > app.ts && jj git push -c @", PLAIN)

    def test_blocks_a_push_on_a_later_line(self):
        self.assertBlocked("echo hi\njj git push -b a-mark", PLAIN)
        self.assertBlocked("jj git push -b feat\njj git push -b a-mark", PLAIN)

    def test_blocks_two_pushes_in_one_command(self):
        self.assertBlocked("jj git push -b feat && jj git push -b a-mark", PLAIN)

    def test_blocks_wrappers_and_compound_forms(self):
        for command in ("env jj git push -b feat", "timeout 60 jj git push -b feat",
                        "bash -c 'jj git push -b feat'", "{ jj git push -b feat; }",
                        "if true; then jj git push -b feat; fi", "eval jj git push -b feat",
                        "echo 'jj git push -b feat' | sh", "jj util exec -- jj git push -b feat"):
            self.assertBlocked(command, PLAIN)

    def test_blocks_global_flags_before_the_subcommand(self):
        self.assertBlocked("jj --config ui.color=never git push -b feat", "--config")

    def test_blocks_a_shell_expansion(self):
        self.assertBlocked('jj git push -b "$B"', PLAIN)

    def test_blocks_an_alias_that_runs_another_program(self):
        self.assertBlocked("jj spr diff", "can't check")
        self.assertBlocked("jj pr submit", "can't check")

    def test_blocks_a_stack_tool_run_directly(self):
        self.assertBlocked("jj-vine push", PLAIN)

    def test_blocks_an_alias_defined_on_the_command_line(self):
        self.assertBlocked("""jj x --config 'aliases.x=["git","p\\u0075sh"]'""", "alias")

    def test_blocks_a_repo_reached_by_a_path_it_cannot_follow(self):
        self.assertBlocked("cd - && jj git push -b a-mark", "which repo")
        self.assertBlocked(f"cd {self.home} && cd repo && jj git push -b a-mark", "which repo",
                           cwd="/")

    # Out of scope.

    def test_ignores_commands_that_do_not_push_with_jj(self):
        self.assertAllowed("jj back")
        self.assertAllowed("git log --grep push")
        self.assertAllowed("jj log -r feat")

    def test_ignores_push_in_a_message(self):
        self.assertAllowed('jj describe -m "fix the push guard"')
        self.assertAllowed('gh pr create --title "x" --body "run jj git push -c @ first"')

    def test_ignores_push_in_text_a_quoted_heredoc_writes(self):
        note = "cat > note.md <<'E'\nrun `jj git push`, costs $5\nE"
        self.assertAllowed(note)
        self.assertAllowed(note, cwd=self.home)
        self.assertAllowed(note.replace("'E'", '"E"') + "\njj log -r feat")
        self.assertAllowed("cat > note.md <<-'E'\n\tjj git push\n\tE")

    def test_blocks_a_push_in_a_heredoc_a_shell_could_run(self):
        body = "<<'E'\njj git push -b a-mark\nE"
        for command in (f"bash {body}", f"cat {body.replace(chr(10), ' | sh' + chr(10), 1)}",
                        f"{{ cat {body}\n}} | zsh", f"cat > x {body}\nbash x",
                        f"cat > x {body}\n. ./x", f"cat > x {body}\nsource x"):
            self.assertBlocked(command, PLAIN)

    def test_blocks_a_push_in_a_heredoc_the_shell_expands(self):
        self.assertBlocked("cat <<E\n$(jj git push -b a-mark)\nE", PLAIN)

    def test_blocks_a_push_beside_a_quoted_heredoc(self):
        self.assertBlocked("cat > note.md <<'E'\nhi\nE\njj git push -b a-mark", PLAIN)
        self.assertBlocked("cat <<<'E'\njj git push -b a-mark\nE", PLAIN)

    def test_says_what_to_do_when_a_command_in_an_unknown_repo_does_not_push(self):
        self.assertBlocked('jj log -r "$B" && echo push', "If this command doesn't push",
                           cwd=self.home)

    def test_ignores_a_repo_without_a_push_gate(self):
        other = self.make_repo("plain", gate=False)
        self.assertAllowed("jj bookmark set feat -r a-mark && jj git push -b feat", cwd=other)

    def test_ignores_a_directory_outside_any_jj_repo(self):
        self.assertAllowed("jj git push -b a-mark", cwd=self.home)


if __name__ == "__main__":
    unittest.main()
