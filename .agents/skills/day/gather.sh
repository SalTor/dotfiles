#!/bin/bash
# Prints the state the day skill works from. Read-only.
# usage: gather.sh start|end|sync [since-UTC-ISO]
#   start: since = the last "end of day" heading in topics.md
#   end, sync: since = today 00:00 Eastern
# Run from the home session's folder (the one holding _unfiled/topics.md).
set -u
mode="${1:-sync}"
dir="${DAY_DIR:-$PWD/_unfiled}"
topics="$dir/topics.md"
today_json="$dir/today.json"
# org, repos and wiki_repo, kept out of this public repo
local_env="$(dirname "${BASH_SOURCE[0]}")/local.env"
if [ ! -f "$local_env" ]; then
  echo "gather.sh: write $local_env first: org=\"<owner>\" repos=\"<repo> <repo>\" wiki_repo=\"<repo>\", one per line" >&2
  exit 1
fi
. "$local_env"
repos="${DAY_REPOS:-$repos}"

et_to_utc() { # "YYYY-MM-DD HH:MM" Eastern -> UTC ISO
  local epoch
  epoch=$(TZ=America/New_York date -j -f '%Y-%m-%d %H:%M' "$1" +%s 2>/dev/null) || return 1
  date -u -r "$epoch" +%Y-%m-%dT%H:%M:%SZ
}

since="${2:-}"
if [ -z "$since" ]; then
  if [ "$mode" = start ] && [ -f "$topics" ]; then
    last=$(grep -E '^### .*[0-9]{4}-[0-9]{2}-[0-9]{2}, end of day' "$topics" | tail -1)
    d=$(printf '%s' "$last" | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' | head -1)
    t=$(printf '%s' "$last" | grep -oE '\(([0-9]{2}:[0-9]{2})' | tr -d '(' | head -1)
    [ -n "$d" ] && since=$(et_to_utc "$d ${t:-17:00}")
  fi
  [ -z "$since" ] && since=$(et_to_utc "$(TZ=America/New_York date +%Y-%m-%d) 00:00")
fi

echo "== now: $(TZ=America/New_York date '+%a %Y-%m-%d %H:%M ET')   mode: $mode   since: $since"

echo; echo "== focuses (today.json)"
if [ -f "$today_json" ]; then
  jq -r '"date \(.date)", (.topics[] | "\(.n) \(.title) [\(.issue // "-")] chat=\(.chat)\n    next: \(.next // "-")")' "$today_json"
else
  echo "(no today.json)"
fi

echo; echo "== last log headings (topics.md)"
[ -f "$topics" ] && grep -nE '^### ' "$topics" | tail -4

for r in $repos; do
  out=$(gh pr list -R "$org/$r" --author @me --state all --search "updated:>=$since" --limit 60 \
    --json number,state,isDraft,title,reviewDecision,mergeable,statusCheckRollup \
    --jq '.[] | "\(.number) \(.state)\(if .isDraft then " draft" else "" end) review=\(.reviewDecision // "" | if . == "" then "none" else . end) \(.mergeable) fail=\([.statusCheckRollup[] | select(.conclusion == "FAILURE")] | length) pending=\([.statusCheckRollup[] | select(.status == "IN_PROGRESS" or .status == "QUEUED")] | length)  \(.title[0:80])"' 2>&1)
  [ -n "$out" ] && { echo; echo "== $r: my PRs updated since"; echo "$out"; }
done

echo; echo "== my open PRs, counts per repo (open / draft / approved)"
for r in $repos; do
  gh pr list -R "$org/$r" --author @me --state open --limit 200 --json isDraft,reviewDecision \
    --jq "\"$r: \(length) / \([.[] | select(.isDraft)] | length) / \([.[] | select(.reviewDecision == \"APPROVED\")] | length)\"" 2>/dev/null
done
echo "approved and unmerged:"
for r in $repos; do
  gh pr list -R "$org/$r" --author @me --state open --limit 200 --json number,title,reviewDecision,isDraft \
    --jq ".[] | select(.reviewDecision == \"APPROVED\") | \"  $r#\(.number)\(if .isDraft then \" draft\" else \"\" end) \(.title[0:80])\"" 2>/dev/null
done

echo; echo "== review requested of me (open)"
gh search prs --review-requested=@me --state=open --owner "$org" --limit 40 --json number,repository,title,updatedAt \
  --jq 'sort_by(.updatedAt) | reverse | .[] | "\(.repository.name)#\(.number) \(.updatedAt[5:10]) \(.title[0:80])"' 2>&1

echo; echo "== reviews I gave since"
gh search prs --reviewed-by=@me --owner "$org" --updated ">=${since:0:10}" --limit 40 --json number,repository,title,state,author \
  --jq '.[] | select(.author.login != "SalTor") | "\(.repository.name)#\(.number) \(.state) \(.title[0:80])"' 2>&1

echo; echo "== friday inbox (headlines)"
friday inbox 2>&1 | grep -vE '^ {10}' | cut -c1-170 | awk '/^Resume/ {resume=1} resume && ++n > 6 {next} {print}'

echo; echo "== reminders"
friday remind --list 2>&1 | cut -c1-170

echo; echo "== my in-progress issues"
friday list --mine --column in-progress 2>&1 | cut -c1-150

echo; echo "== wiki main: my commits since (board edits folded)"
gh api "repos/$org/$wiki_repo/commits?since=$since&per_page=100" \
  --jq '.[] | select(.commit.author.name | test("saltor|Sal"; "i")) | .commit.message | split("\n")[0]' 2>&1 \
  | awk '/^docs\(boards?\)/ {b++; next} {print "  " substr($0, 1, 130)} END {if (b) print "  (+" b " board edits)"}'

echo; echo "== processes listening on dev ports (3000-3999, 4173-4179, 5173-5179, 7233, 8080-8089)"
lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | awk 'NR>1 {split($9, a, ":"); p=a[length(a)]+0; if ((p>=3000&&p<=3999)||(p>=4173&&p<=4179)||(p>=5173&&p<=5179)||p==7233||(p>=8080&&p<=8089)) print "  " $1 " pid=" $2 " port=" p}' | sort -u
