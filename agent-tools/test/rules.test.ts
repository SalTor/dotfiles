// The judging runs in process over a temporary home; the last three groups run the hook as the
// harness does, a payload on stdin, with the real jj.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { afterAll, assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { judge } from "../src/rules/hook.ts";
import { ask, block, hint, strongest } from "../src/rules/verdict.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "rules-")));
const wiki = join(home, "wiki");
mkdirSync(join(wiki, ".claude", "worktrees", "wt"), { recursive: true });
afterAll(() => rmSync(home, { recursive: true }));

const judged = (
  tool: string,
  input: { command?: string; file?: string },
  cwd: string,
) =>
  judge(
    { tool, command: input.command ?? "", file: input.file ?? "", cwd },
    { home, env: { HOME: home } },
  ).pipe(Effect.provide(NodeServices.layer));
const bash = (command: string, cwd = home) => judged("Bash", { command }, cwd);
const edit = (file: string) => judged("Edit", { file }, home);

/** every command gets this verdict, its reason holding `says` */
const each = (
  kind: "block" | "ask" | "hint" | "pass",
  cwd: string,
  commands: ReadonlyArray<string>,
  says = "",
) =>
  Effect.gen(function* () {
    for (const command of commands) {
      const verdict = yield* bash(command, cwd);
      assert.strictEqual(verdict?.kind ?? "pass", kind, command);
      assert.include(verdict?.why ?? "", says, command);
    }
  });

describe("verdicts", () => {
  it("a block wins, asks join, a hint is last", () => {
    assert.deepStrictEqual(
      strongest([hint("h"), ask("a"), block("b")]),
      block("b"),
    );
    assert.deepStrictEqual(
      strongest([ask("a"), hint("h"), ask("b")]),
      ask("a b"),
    );
    assert.deepStrictEqual(strongest([hint("h"), hint("i")]), hint("h"));
    assert.isUndefined(strongest([]));
  });
});

describe("sql", () => {
  writeFileSync(join(home, "q.sql"), "update orders set x = 1;");

  it.effect("a write asks: in a flag, a file, a heredoc, or on a later line", () =>
    each("ask", home, [
      'psql "postgresql://h:5439/db" -c "insert into t values (1)"',
      "mysql --host h --port 1 db -e 'DROP TABLE users'",
      'psql "postgresql://h/db" -f q.sql',
      'psql "postgresql://h/db" --file=q.sql',
      "psql db <<'EOF'\ndelete from t;\nEOF",
      'cd /tmp\npsql db -c "drop table x"',
    ]),
  );

  it.effect("a read passes, and so does the text in another program", () =>
    each("pass", home, [
      'psql "postgresql://h/db" --csv -c "select truncate(price, 2), updated_at from t limit 5" > out.csv',
      'psql "postgresql://h/db" -f no-such-file.sql',
      "echo 'delete from t'",
    ]),
  );
});

describe("approving by the API", () => {
  it.effect("asks for APPROVE, not for COMMENT", () =>
    Effect.gen(function* () {
      yield* each("ask", home, [
        "gh api repos/o/r/pulls/1/reviews -f event=APPROVE",
      ]);
      yield* each("pass", home, [
        "gh api repos/o/r/pulls/1/reviews -f event=COMMENT -f body=ok",
      ]);
    }),
  );
});

describe("the wiki's root", () => {
  it.effect("edits block, except in a worktree, a workspace and the root-only files", () =>
    Effect.gen(function* () {
      for (const file of ["wiki/index.md", "wiki/sub/agenda.md"])
        assert.include(
          (yield* edit(join(home, file)))?.why,
          "wiki-workspaces",
          file,
        );
      for (const file of [
        "wiki/.claude/worktrees/wt/index.md",
        ".wiki-workspaces/x/index.md",
        "wiki/agenda.md",
        "wiki/_unfiled/draft.md",
      ])
        assert.isUndefined(yield* edit(join(home, file)), file);
    }),
  );

  it.effect("writes that land in it block", () =>
    each("block", wiki, [
      "echo hi > out.txt",
      "echo hi > notes/$NOPE_X.md",
      "D=~/wiki; echo hi > $D/log.md",
      'D="$HOME/wiki"; cd $D && echo hi > log.md',
      'echo hi > "$HOME/wiki/log.md"',
      "cd /tmp\ncd ~/wiki\necho hi >> log.md",
      "cd ~/wiki && sed -i '' s/a/b/ log.md",
      "(cd /tmp && ls); echo hi > log.md",
      "echo $(echo hi > log.md)",
      "for f in a; do touch log.md; done",
      "ls &> log.md",
      "rm agenda.md",
      "rm _unfiled/draft.md",
      "git commit -m x",
      "jj describe -m x",
    ]),
  );

  it.effect("writes that land elsewhere, reads and quoted arrows pass", () =>
    each("pass", wiki, [
      "D=/tmp/x; mkdir -p $D && echo hi > $D/out.txt",
      'D=/tmp/x\nR="$D/runs"\ncat a > "$R/out.txt" 2>&1',
      "D=/tmp/x; cd $D && echo hi > out.txt",
      "cd /tmp/x\necho hi > out.txt\ncd ~/wiki",
      "cd /tmp/x && echo hi > out.txt; (cd ~/wiki && ls)",
      "cd /tmp/x && sed -i '' s/a/b/ notes.py",
      'cd "$(mktemp -d)" && echo hi > out.txt',
      'cd "$(mktemp -d)" && echo $(echo hi > out.txt)',
      "echo hi > $NOPE_X/out.txt",
      "for q in a b; do sh x.sh > $q/result.csv; done",
      "[[ $a > $b ]] && echo later",
      "ls 2>&1 >/dev/null; ls 2>/dev/null &>/dev/null",
      "echo 'a > b' \"c > d\" # e > f",
      "cat > /tmp/x <<'EOF'\na > b\nEOF",
      "cd ~/wiki && grep -r foo . > /tmp/out.txt",
      "friday log CT-1 'a > b'",
      "echo hi >> agenda.md",
      "echo hi >> _unfiled/draft.md",
    ]),
  );

  it.effect("moving main or forcing a push blocks in a workspace too", () => {
    const workspace = join(home, ".wiki-workspaces", "x");
    return Effect.gen(function* () {
      yield* each(
        "block",
        workspace,
        ["jj bookmark set main -r @", "git branch -f main"],
        "main",
      );
      yield* each(
        "block",
        workspace,
        ["git push --force origin x"],
        "force-push",
      );
      yield* each("pass", workspace, [
        "jj describe -m x",
        "git push origin HEAD:main",
      ]);
    });
  });
});

describe("tools in place of a hand-typed sequence", () => {
  it.effect("a workspace added by hand under ~/code blocks, naming ws new", () =>
    Effect.gen(function* () {
      yield* each(
        "block",
        home,
        [
          "jj workspace add --name fix -r 'trunk()' ~/code/workspaces/shop/fix",
          "cd ~/code/shop && jj workspace add ../workspaces/shop/fix",
          "jj -R ~/code/shop workspace add ~/code/workspaces/shop/fix --name fix",
        ],
        "ws new fix --repo shop",
      );
      yield* each(
        "block",
        home,
        ["jj workspace add ~/code/shop-fix"],
        "ws new <slug>",
      );
      yield* each("pass", home, [
        "jj workspace add --name x -r main@origin ~/.wiki-workspaces/x",
        "jj workspace add --help",
        "jj workspace list",
        "friday log CT-1 'jj workspace add ~/code/workspaces/a/b'",
      ]);
    }),
  );

  it.effect("the hint is the command to run, with what is known of it", () =>
    Effect.gen(function* () {
      for (const [command, instead] of [
        ["gh pr view 12 --repo a/b --json reviews", "prctx 12 --repo a/b"],
        ["R=a/b; gh pr view --repo=$R 12 --comments", "prctx 12 --repo a/b"],
        ["gh pr view --json comments -q .comments", "prctx"],
        ["gh api repos/a/b/issues/12/comments", "prctx 12 --repo a/b"],
        [
          "for n in 1 2; do gh pr view $n --repo a/b --json state,isDraft; done",
          "prctx <number> <number> --repo a/b",
        ],
        ["for n in 1 2; do gh pr checks $n; done", "prctx <number> <number>"],
      ] as const)
        yield* each("hint", home, [command], `Next time run \`${instead}\`:`);
    }),
  );

  it.effect("reading a PR's feedback hints at prctx; other gh calls do not", () =>
    Effect.gen(function* () {
      yield* each(
        "hint",
        home,
        [
          "gh pr view 12 --repo a/b --json title,reviews,comments",
          "gh pr view 12 --comments",
          "gh api repos/a/b/pulls/12/comments --paginate | jq .",
          "gh api graphql -f query='{ repository { pullRequest { reviewThreads { nodes { id } } } } }'",
        ],
        "prctx",
      );
      yield* each("pass", home, [
        "gh pr view 12 --json headRefOid -q .headRefOid",
        "gh pr checks 12",
        "gh api repos/a/b/pulls/12/comments -f body=hi",
        "gh api graphql -f query='mutation { resolveReviewThread { thread { id } } } # reviewThreads'",
        "prctx 12",
        "for n in 1 2; do gh pr view $n --json body -q .body > $n.md; done",
        "for i in 1 2 3; do gh pr view 12 --json state; sleep 30; done",
        "for n in 1 2; do gh pr checks $n --watch; done",
      ]);
    }),
  );
});

const env: Record<string, string | undefined> = {
  ...process.env,
  HOME: home,
  JJ_USER: "t",
  JJ_EMAIL: "t@example.com",
  REVIEW_LEDGER: join(home, "ledger.jsonl"),
};
// the real jj config makes commits by anyone else immutable, which moves @ off them
delete env.JJ_CONFIG;
delete env.XDG_CONFIG_HOME;

const MAIN = join(import.meta.dirname, "..", "src", "rules", "main.ts");
const hook = (payload: string) => {
  const ran = spawnSync(process.execPath, [MAIN], {
    input: payload,
    env,
    encoding: "utf8",
  });
  return { code: ran.status, out: ran.stdout, err: ran.stderr };
};
const call = (command: string, cwd = home) =>
  hook(JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd }));

describe("the hook as the harness runs it", () => {
  it("block is exit 2 on stderr; ask and hint are JSON; silence and nonsense pass", () => {
    const blocked = call("echo hi > ~/wiki/log.md");
    assert.deepStrictEqual([blocked.code, blocked.out], [2, ""]);
    assert.include(blocked.err, "shared root");
    const asked = call("psql db -c 'drop table x'");
    assert.strictEqual(asked.code, 0);
    assert.strictEqual(
      JSON.parse(asked.out).hookSpecificOutput.permissionDecision,
      "ask",
    );
    const hinted = JSON.parse(
      call("gh pr view 1 --comments").out,
    ).hookSpecificOutput;
    assert.include(hinted.additionalContext, "prctx");
    assert.notProperty(hinted, "permissionDecision");
    for (const quiet of [
      call("ls"),
      hook("not json"),
      hook("null"),
      hook('{"tool_name":"Bash"}'),
    ])
      assert.deepStrictEqual(quiet, { code: 0, out: "", err: "" });
  }, 20_000);
});

const jj = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("jj", args, { cwd, env, stdio: "pipe" });
const repo = (name: string) => {
  const path = join(home, name);
  mkdirSync(path);
  jj(path, "git", "init");
  return path;
};

describe.skipIf(spawnSync("jj", ["--version"]).status !== 0)("jj abandon", () => {
  it("blocks with a bookmark on the commit or above it, by -R and on a later line too", () => {
    const r = repo("marked");
    jj(r, "new", "-m", "base");
    jj(r, "new", "-m", "top");
    jj(r, "bookmark", "create", "feat", "-r", "@");
    for (const ran of [
      call("jj abandon @-", r),
      call(`jj -R ${r} abandon @`),
      call(`cd ${r}\njj abandon @`),
    ]) {
      assert.strictEqual(ran.code, 2, ran.err);
      assert.include(ran.err, "feat");
    }
  }, 20_000);

  it("lets a scratch commit go", () => {
    const r = repo("scratch");
    jj(r, "new", "-m", "scratch");
    assert.strictEqual(call("jj abandon @", r).code, 0);
  }, 20_000);
});

const LEDGER = "dotfiles/.agents/skills/review/ledger.py";

describe.skipIf(!existsSync(join(homedir(), LEDGER)))("opening a PR", () => {
  it("blocks until its commits are reviewed; a draft or the skip phrase passes", () => {
    cpSync(join(homedir(), LEDGER), join(home, LEDGER), { recursive: true });
    const r = repo("pr");
    writeFileSync(join(r, "a.txt"), "a\n");
    jj(r, "commit", "-m", "x: add a");
    const open = "gh pr create --title x --body b";
    const blocked = call(open, r);
    assert.strictEqual(blocked.code, 2);
    assert.include(blocked.err, "Not reviewed");
    assert.strictEqual(call(`cd ${r}\n${open}`).code, 2);
    assert.strictEqual(call(`${open} --draft`, r).code, 0);
    assert.strictEqual(
      call("gh pr create --title x --body 'Not reviewed before opening.'", r)
        .code,
      0,
    );
    execFileSync(
      "python3",
      [join(home, LEDGER), "record", "@-", "--lenses", "generalist"],
      { cwd: r, env, stdio: "pipe" },
    );
    assert.deepStrictEqual(call(open, r), { code: 0, out: "", err: "" });
  }, 30_000);
});
