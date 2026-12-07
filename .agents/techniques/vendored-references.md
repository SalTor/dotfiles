# Vendored references

Upstream source for third-party libraries is vendored locally as read-only reference material, so that real source can be consulted instead of guessed at.

The store is `~/.references/`, shared by every repo and worktree and outside any repo, so nothing there is ever committed. It varies per machine and may not exist yet.

## Naming

Each checkout is named `<repo>@<version>`, such as `~/.references/acme-parser@2.4.1`.

- `<repo>` is the repository name as upstream names it, never the package name
  - A scoped name like `@acme/react-widgets` would nest a directory
  - Prefix the org when the bare repo name is too generic to stand alone in a flat store: `acme/widgets` becomes `acme-widgets@5.1.0`, not `widgets@5.1.0`
- `<version>` is the version the project actually depends on, read from its lockfile or manifest, with no leading `v`
- When no released version applies, as when vendoring a moving branch, use `<repo>@main` or `<repo>@<short-sha>`

## Cloning

- Check `ls -d ~/.references/<repo>@*` before cloning, and confirm the version there matches what the project depends on. Reference source from the wrong version is worse than none.
- Upstream tags are often `v`-prefixed even though the directory is not: `git clone --depth 1 --branch v2.4.1 https://github.com/acme/parser ~/.references/acme-parser@2.4.1`
- When `v<version>` is not a tag, list the tags with `git ls-remote --tags <url>`. Monorepos often tag as `<package>@<version>`.
- Find the upstream repo from the package's own `repository` field (`npm view <pkg>@<version> repository`), not from memory: a package can move repos between majors (`effect` 4.x betas were tagged in `Effect-TS/effect-smol`, its stable releases in `Effect-TS/effect`).
- Where a hook blocks `git` (a jj repo), clone with jj instead. Run each command alone, since a compound command naming git can be refused:
  - `jj git clone <url> ~/.references/<repo>@<version>` (no `--branch` for a tag, and `--depth` drops the tags you need)
  - Find the tag with `jj -R <dir> tag list -T 'name ++ "\n"' | rg '<pattern>'`. The output quotes each name (`"effect@4.1.4"`), so a `^effect@` anchor misses; match `'"effect@4\.1\.4"'`. Name patterns need quotes too, as in `tag list 'exact:"effect@4.1.4"'`
  - Check out the tag with `jj -R <dir> new 'tags(exact:"<tag>")'`. A bare tag name containing `@` can parse as `name@remote`
- Versioned checkouts are pinned and immutable; do not `pull` one
  - To move to a newer version, clone it alongside and leave the old checkout in place. The store is pruned by hand, not by agents.
  - Only `@main` checkouts get refreshed, with `git -C ~/.references/<repo>@main pull`

## Rules

- Prefer examples, tests, and patterns from vendored source over generated guesses or web search results
- Vendor a repository whenever reading its real source would settle a question that docs or guesswork would not. Do this without asking, then say what was vendored and why.
- Read-only: do not edit vendored files unless explicitly asked, and never copy them into a commit
- Do not import from vendored source. Application code continues importing from normal package dependencies.
- The store is outside the project, so `rg` and file-search tools never reach it from a repo. Search it by explicit path: `rg <pattern> ~/.references/<repo>@<version>`
- Do not cite vendored paths in commit messages, PR descriptions, or committed docs, since nobody else has them. Cite the upstream repo and version instead.
