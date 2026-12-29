# Related work lens

Read the `## Related work` section of the scratch file first. It lists the domains the diff hits, the wiki pages to read (paths under the vault root it names), and the open and recently finished issues in those domains.

## Steps

1. Read every listed page.
2. Scan the issue titles. Run `friday show <id>` on the few that touch what the diff changes.
3. Check the diff against that work. Report where the diff:
   - reimplements or sidesteps something a recent refactor centralized (a new field or helper answering a question a canonical function already answers)
   - conflicts with an in-progress change in the same area
   - contradicts a rule a page states
   - duplicates planned work

Calling the canonical function is not enough. Check that every value the diff derives in that area comes from the function's answer. A field that splits off part of that answer, or recomputes part of it with an older rule beside it, is a finding or a question.

A page or issue that describes this diff's own work (it names the PR, its spec, or its issue) states the author's intent. It is not a rule to check the diff against.

## Reporting

- Each finding names the issue or page, its owner (the assignee), and the diff line, and quotes the page or issue text it relies on.
- A direction question rather than a demonstrable failure goes under Questions for the author, addressed so the author knows whom to ask: "<issue> (<owner>) moved this rule into `<function>`; should this field come from it?"
