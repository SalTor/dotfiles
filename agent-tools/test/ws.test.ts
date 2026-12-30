// Real folders under a temporary home; jj, trash, trust and the installers are answered for.
import { mkdirSync, writeFileSync } from "node:fs";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { TestClock } from "effect/testing";
import { NO_PURPOSE, formatRow, parseRow } from "../src/ws/ledger.ts";
import { Places } from "../src/ws/places.ts";
import { ready } from "../src/ws/ready.ts";
import { create, list, remove } from "../src/ws/workspaces.ts";
import { type Answer, type Call, RUNNING, fakeProc } from "./fake-proc.ts";

const HEAD = "# Ledger\n\n| repo | slug | opened | owner | for |\n|---|---|---|---|---|\n";
const row = (slug: string) => `| shop | ${slug} | 2026-01-02 | Sal | why |\n`;

interface World {
  readonly home: string;
  readonly calls: Call[];
  readonly write: (file: string, text: string) => Effect.Effect<void, unknown>;
  readonly read: (file: string) => Effect.Effect<string, unknown>;
  readonly exists: (file: string) => Effect.Effect<boolean, unknown>;
}

/** a home with one primary checkout, `shop`; `jj workspace add` makes the folder as jj does */
const world = <A, E>(
  use: (world: World) => Effect.Effect<A, E, any>,
  answer: Answer = () => undefined,
) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* files.realPath(yield* files.makeTempDirectoryScoped());
    const at = (file: string) => path.join(home, file);
    const write = (file: string, text: string) =>
      Effect.andThen(
        files.makeDirectory(path.dirname(at(file)), { recursive: true }),
        files.writeFileString(at(file), text),
      );
    yield* files.makeDirectory(at("code/shop/.jj/repo"), { recursive: true });
    yield* write("code/shop/pnpm-lock.yaml", "");
    yield* write("code/workspaces/LEDGER.md", HEAD);
    const calls: Call[] = [];
    const proc = fakeProc((call) => {
      const custom = answer(call);
      if (custom !== undefined) return custom;
      const words = call.args.join(" ");
      if (words.includes("workspace list")) return "default\ntaken\nold-fix\n";
      if (words.includes("workspace add")) {
        // as jj 0.4x does
        if (words.includes("--ignore-working-copy"))
          return { code: 1, stderr: "Don't use --ignore-working-copy." };
        const folder = call.args.at(-3);
        mkdirSync(`${folder}/.jj`, { recursive: true });
        writeFileSync(`${folder}/.jj/repo`, "../../../../shop/.jj/repo");
      }
      return "";
    }, calls);
    return yield* use({
      home,
      calls,
      write,
      read: (file) => files.readFileString(at(file)),
      exists: (file) => files.exists(at(file)),
    }).pipe(Effect.provide(Layer.mergeAll(proc, Places.at(home))));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

/** a workspace folder of `shop`, as jj leaves it */
const made = (w: World, slug: string) =>
  Effect.andThen(
    w.write(`code/workspaces/shop/${slug}/.jj/repo`, "../../../../shop/.jj/repo"),
    w.write(`code/workspaces/shop/${slug}/pnpm-lock.yaml`, ""),
  );

const options = { purpose: "CT-1 | why", owner: "Sal" };

describe("the ledger", () => {
  it("a row survives a pipe in its text, and a heading is no row", () => {
    const entry = { repo: "shop", slug: "a", opened: "2026-01-02", owner: "Sal", purpose: "x | y" };
    assert.strictEqual(parseRow(formatRow(entry))?.purpose, "x \\| y");
    assert.isUndefined(parseRow("| repo | slug | opened | owner | for |"));
    assert.isUndefined(parseRow("|---|---|---|---|---|"));
  });
});

describe("ws ready", () => {
  it.effect("copies local config, trusts, installs and adds a row; a second run changes nothing", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-28T17:00:00Z"));
        yield* w.write("code/shop/.env", "A=1");
        yield* w.write("code/shop/apps/web/.env", "B=1");
        yield* w.write("code/shop/node_modules/x/.env", "no");
        yield* made(w, "fix");
        const folder = `${w.home}/code/workspaces/shop/fix`;
        const steps = yield* ready(folder, options);
        assert.deepStrictEqual(steps.map((step) => [step.step, step.ok]), [
          ["local config", true],
          ["trust", true],
          ["ledger", true],
          ["install", true],
        ]);
        assert.strictEqual(steps[0]?.said, "copied .env, apps/web/.env");
        assert.strictEqual(yield* w.read("code/workspaces/shop/fix/apps/web/.env"), "B=1");
        assert.isFalse(yield* w.exists("code/workspaces/shop/fix/node_modules"));
        assert.deepInclude(w.calls, {
          command: "pnpm",
          args: ["install", "--frozen-lockfile"],
          cwd: folder,
        });
        const ledger = yield* w.read("code/workspaces/LEDGER.md");
        assert.strictEqual(ledger, `${HEAD}| shop | fix | 2026-12-28 | Sal | CT-1 \\| why |\n`);

        yield* w.write("code/workspaces/shop/fix/.env", "mine");
        yield* ready(folder, options);
        assert.strictEqual(yield* w.read("code/workspaces/shop/fix/.env"), "mine");
        assert.strictEqual(yield* w.read("code/workspaces/LEDGER.md"), ledger);
      }),
    ),
  );

  it.effect(".worktreeinclude decides what is copied, folders included", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* w.write("code/shop/.worktreeinclude", "# local\n.shopify\n");
        yield* w.write("code/shop/.env", "A=1");
        yield* w.write("code/shop/.shopify/project.json", "{}");
        yield* made(w, "fix");
        yield* ready(`${w.home}/code/workspaces/shop/fix`, options);
        assert.isTrue(yield* w.exists("code/workspaces/shop/fix/.shopify/project.json"));
        assert.isFalse(yield* w.exists("code/workspaces/shop/fix/.env"));
      }),
    ),
  );

  it.effect("a failed install is reported, with the row and the config still there", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          yield* w.write("code/shop/.env", "A=1");
          yield* made(w, "fix");
          const steps = yield* ready(`${w.home}/code/workspaces/shop/fix`, options);
          assert.deepStrictEqual(steps.filter((step) => !step.ok), [
            { step: "install", ok: false, said: "pnpm install --frozen-lockfile exited 1: lockfile is stale" },
          ]);
          assert.include(yield* w.read("code/workspaces/LEDGER.md"), "| fix |");
        }),
      (call) =>
        call.command === "pnpm" ? { code: 1, stdout: "lockfile is stale" } : undefined,
    ),
  );

  it.effect("an install that outlives the wait is not a failure, and says where to look", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          yield* made(w, "fix");
          const steps = yield* ready(`${w.home}/code/workspaces/shop/fix`, options);
          assert.isTrue(steps.at(-1)?.ok);
          assert.match(steps.at(-1)!.said, /still running.*fix\/\.jj\/ws-install\.log/);
        }),
      (call) => (call.command === "pnpm" ? RUNNING : undefined),
    ),
  );

  it.effect("clears rows without a purpose whose folder is gone, and no others", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* made(w, "fix");
        yield* made(w, "auto-here");
        const auto = (slug: string) => row(slug).replace("why", NO_PURPOSE);
        yield* w.write(
          "code/workspaces/LEDGER.md",
          HEAD + row("gone") + auto("auto-gone") + auto("auto-here"),
        );
        yield* ready(`${w.home}/code/workspaces/shop/fix`, options);
        const ledger = yield* w.read("code/workspaces/LEDGER.md");
        assert.isTrue(ledger.startsWith(HEAD + row("gone") + auto("auto-here") + "| shop | fix |"));
      }),
    ),
  );

  it.effect("a workspace elsewhere is only trusted", () =>
    world((w) =>
      Effect.gen(function* () {
        const steps = yield* ready(`${w.home}/.wiki-workspaces/x`, options);
        assert.deepStrictEqual(steps.map((step) => step.step), ["trust"]);
        assert.strictEqual(yield* w.read("code/workspaces/LEDGER.md"), HEAD);
      }),
    ),
  );
});

const newOptions = (w: World, slug: string) => ({
  ...options,
  slug,
  repo: "shop",
  base: "trunk()",
  cwd: w.home,
});

describe("ws new", () => {
  it.effect("refuses before it makes anything", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          yield* made(w, "here");
          const why = (slug: string, over: object = {}) =>
            Effect.map(
              Effect.flip(create({ ...newOptions(w, slug), ...over })),
              (error) => error.message,
            );
          assert.match(yield* why("Bad_Slug"), /kebab-case/);
          assert.match(yield* why("here"), /already exists/);
          assert.match(yield* why("taken"), /already has a workspace named taken/);
          assert.match(yield* why("a", { repo: "nope" }), /not a jj checkout/);
          assert.match(yield* why("a", { base: "gone" }), /doesn't exist/);
          assert.isFalse(w.calls.some((call) => call.args.includes("add")));
        }),
      (call) =>
        call.args.includes("gone")
          ? { code: 1, stderr: "Revision `gone` doesn't exist" }
          : undefined,
    ),
  );

  it.effect("finds the repo from inside one of its workspaces", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* made(w, "here");
        yield* create({
          ...newOptions(w, "next"),
          repo: undefined,
          cwd: `${w.home}/code/workspaces/shop/here`,
        });
        const add = w.calls.find((call) => call.args.includes("add"));
        assert.deepStrictEqual(add?.args.slice(-3), [
          `${w.home}/code/workspaces/shop/next`,
          "-R",
          `${w.home}/code/shop`,
        ]);
      }),
    ),
  );
});

/** the two checkouts that are not under ~/code */
const outside = (w: World) =>
  Effect.andThen(
    w.write("dotfiles/.jj/repo/x", ""),
    w.write("wiki/.jj/repo/x", ""),
  );
const addCall = (w: World) => w.calls.find((call) => call.args.includes("add"))?.args ?? [];

describe("the checkouts outside ~/code", () => {
  it.effect("dotfiles gets its workspace beside the others, on the commit its checkout is on", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* outside(w);
        yield* create({ ...newOptions(w, "fix"), repo: "dotfiles", base: undefined });
        const folder = `${w.home}/code/workspaces/dotfiles/fix`;
        assert.deepStrictEqual(addCall(w), [
          "workspace", "add", "--name", "fix", "-r", "default@-", folder, "-R", `${w.home}/dotfiles`,
        ]);
        assert.include(yield* w.read("code/workspaces/LEDGER.md"), "| dotfiles | fix |");
      }),
    ),
  );

  it.effect("the wiki gets it under ~/.wiki-workspaces off trunk, trusted, with no ledger row", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* outside(w);
        const made = yield* create({ ...newOptions(w, "ci-page"), repo: "wiki", base: undefined });
        assert.strictEqual(made.folder, `${w.home}/.wiki-workspaces/ci-page`);
        assert.deepStrictEqual(made.steps.map((step) => step.step), ["trust"]);
        assert.include(addCall(w), "trunk()");
        assert.strictEqual(yield* w.read("code/workspaces/LEDGER.md"), HEAD);
      }),
    ),
  );

  it.effect("either is found from inside it, and --base wins", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* outside(w);
        yield* create({
          ...newOptions(w, "fix"),
          repo: undefined,
          base: "abc",
          cwd: `${w.home}/dotfiles/agent-tools`,
        });
        assert.include(addCall(w), "abc");
        assert.include(addCall(w), `${w.home}/dotfiles`);
      }),
    ),
  );

  it.effect("a wiki workspace is removed from its own folder, and kept while it holds work", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          yield* outside(w);
          yield* w.write(".wiki-workspaces/old-fix/.jj/repo", "../../../wiki/.jj/repo");
          const wiki = { ...rmOptions(w, "old-fix"), repo: "wiki" };
          assert.include((yield* Effect.flip(remove(wiki))).message, "uncommitted changes");
          assert.isFalse(w.calls.some((call) => call.command === "trash"));
          yield* remove({ ...wiki, force: true });
          assert.deepStrictEqual(w.calls.find((call) => call.command === "trash")?.args, [
            `${w.home}/.wiki-workspaces/old-fix`,
          ]);
        }),
      (call) => (call.args.includes("@ ~ empty()") ? "x" : undefined),
    ),
  );

  it.effect("list shows wiki workspaces by their last commit, not as missing a row", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          yield* w.write(".wiki-workspaces/ci-page/.jj/repo", "../../../wiki/.jj/repo");
          assert.deepStrictEqual(
            (yield* list("wiki")).map((entry) => [entry.slug, entry.problem, entry.purpose]),
            [["ci-page", "", "last commit: docs(ci): page"]],
          );
        }),
      (call) => (call.args.includes("log") ? "docs(ci): page" : undefined),
    ),
  );
});

describe("a wiki workspace EnterWorktree made", () => {
  const under = (w: World) =>
    Effect.andThen(
      outside(w),
      w.write("code/workspaces/wiki/old-fix/.jj/repo", "../../../../../wiki/.jj/repo"),
    );

  it.effect("is read and removed where it is, under ~/code/workspaces", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          yield* under(w);
          assert.strictEqual((yield* list("wiki"))[0]?.purpose, "last commit: docs: here");
          yield* remove({ ...rmOptions(w, "old-fix", true), repo: "wiki" });
          assert.deepStrictEqual(w.calls.find((call) => call.command === "trash")?.args, [
            `${w.home}/code/workspaces/wiki/old-fix`,
          ]);
        }),
      (call) =>
        call.args.includes("log") && call.args.some((arg) => arg.endsWith("workspaces/wiki/old-fix"))
          ? "docs: here"
          : undefined,
    ),
  );
});

const rmOptions = (w: World, slug: string, force = false) => ({
  slug,
  repo: "shop",
  force,
  cwd: w.home,
});

describe("ws rm", () => {
  it.effect("forgets, trashes and drops only that row", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* made(w, "old-fix");
        yield* w.write("code/workspaces/LEDGER.md", HEAD + row("old-fix") + row("old-fix-2"));
        assert.deepStrictEqual(yield* remove(rmOptions(w, "old-fix")), {
          name: "shop",
          forgot: true,
          trashed: true,
          dropped: 1,
        });
        assert.strictEqual(yield* w.read("code/workspaces/LEDGER.md"), HEAD + row("old-fix-2"));
        assert.isTrue(w.calls.some((call) => call.command === "trash"));
      }),
    ),
  );

  it.effect("keeps one with changes, unpushed commits or edited config, until --force", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          yield* made(w, "old-fix");
          yield* w.write("code/shop/.env", "A=1");
          yield* w.write("code/workspaces/shop/old-fix/.env", "A=2");
          const { message } = yield* Effect.flip(remove(rmOptions(w, "old-fix")));
          assert.include(message, "uncommitted changes");
          assert.include(message, "qrst a commit");
          assert.include(message, "differs from");
          assert.isFalse(
            w.calls.some((call) => call.command === "trash" || call.args.includes("forget")),
          );
          yield* remove(rmOptions(w, "old-fix", true));
          assert.isTrue(w.calls.some((call) => call.command === "trash"));
        }),
      (call) =>
        call.args.includes("@ ~ empty()")
          ? "x"
          : call.args.some((arg) => arg.includes("remote_bookmarks"))
            ? "  qrst a commit\n"
            : undefined,
    ),
  );

  it.effect("keeps a folder jj knows by no such name, since its work cannot be checked", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* made(w, "renamed");
        const { message } = yield* Effect.flip(remove(rmOptions(w, "renamed")));
        assert.match(message, /no workspace named renamed/);
        assert.isFalse(w.calls.some((call) => call.command === "trash"));
        yield* remove(rmOptions(w, "renamed", true));
        assert.isTrue(w.calls.some((call) => call.command === "trash"));
      }),
    ),
  );

  it.effect("refuses from inside it, and one that is not there", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* made(w, "old-fix");
        const cwd = `${w.home}/code/workspaces/shop/old-fix/src`;
        const inside = yield* Effect.flip(remove({ ...rmOptions(w, "old-fix"), cwd }));
        assert.match(inside.message, /this shell is in/);
        const gone = yield* Effect.flip(remove(rmOptions(w, "never")));
        assert.match(gone.message, /has no workspace never/);
      }),
    ),
  );
});

describe("ws list", () => {
  it.effect("shows the last commit of a workspace nobody gave a purpose", () =>
    world(
      (w) =>
        Effect.gen(function* () {
          for (const slug of ["auto", "broken", "fresh", "said"]) yield* made(w, slug);
          const auto = (slug: string) => row(slug).replace("why", NO_PURPOSE);
          yield* w.write(
            "code/workspaces/LEDGER.md",
            HEAD + auto("auto") + auto("broken") + auto("fresh") + auto("gone") + row("said"),
          );
          const listed = yield* list("shop");
          assert.deepStrictEqual(listed.map((entry) => [entry.slug, entry.purpose]), [
            ["auto", "last commit: fix the cart"],
            ["broken", "jj could not read it"],
            ["fresh", "no described commit that trunk lacks"],
            ["gone", NO_PURPOSE],
            ["said", "why"],
          ]);
        }),
      (call) =>
        !call.args.includes("log")
          ? undefined
          : call.args.some((arg) => arg.endsWith("/auto"))
            ? "fix the cart"
            : call.args.some((arg) => arg.endsWith("/broken"))
              ? { code: 1, stderr: "no repo here" }
              : undefined,
    ),
  );

  it.effect("marks a row with no folder and a folder with no row", () =>
    world((w) =>
      Effect.gen(function* () {
        yield* made(w, "both");
        yield* made(w, "unlisted");
        yield* w.write("code/workspaces/shop/notes.sh", "");
        yield* w.write("code/workspaces/LEDGER.md", HEAD + row("both") + row("gone"));
        const listed = yield* list(undefined);
        assert.deepStrictEqual(listed.map((entry) => [entry.slug, entry.problem]), [
          ["both", ""],
          ["gone", "no folder"],
          ["unlisted", "no ledger row"],
        ]);
      }),
    ),
  );
});
