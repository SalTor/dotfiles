# Intent and scope conformance lens

Check the diff against what it claims: the spec, the PR/MR body, and the commit descriptions. Does the code do what they say, and only that?

## Forge links

Also read the PR/MR body and the commit descriptions for references the forge will link to the wrong place.

- GitHub: a bare `#N` links to issue or PR N of this repo. `React error #421`, `step #2`, or another repo's PR number gets a link to an unrelated PR.
- GitLab: `#N` links to an issue, `!N` to an MR.

Each such finding is a `nit`. It quotes the text, names the PR or issue it will link to, and gives the fix:
- another repo: a full URL or `owner/repo#N`
- a real outside target: a link, such as `[React error #421](https://react.dev/errors/421)`
- anything else: a code span
