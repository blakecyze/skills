#!/bin/bash
# Asks other agent CLIs to review the current change, read-only, in a throwaway worktree.
#   second.sh BASE [codex] [cursor]     BASE is a branch or commit; with no names, asks every one installed
# SECOND_LIMIT is how long to wait in seconds (default 300). Exit: 0 answers printed, 1 failed, 2 bad command, 3 nobody to ask.

[ -n "$1" ] || { echo "usage: second.sh BASE [codex] [cursor]" >&2; exit 2; }
base=$1; shift
cd "$(git rev-parse --show-toplevel 2>/dev/null)" 2>/dev/null || { echo "second: not a git repository" >&2; exit 1; }
from=$(git merge-base HEAD "$base" 2>/dev/null) || { echo "second: no commit called $base" >&2; exit 2; }
asked=
for name in "${@:-codex}" ${1:-cursor}; do
  case "$name" in codex) cli=codex ;; cursor) cli=cursor-agent ;; *) echo "second: cannot ask $name" >&2; exit 2 ;; esac
  case " $asked " in *" $name "*) continue ;; esac
  command -v "$cli" >/dev/null && asked="$asked $name" || echo "$name: not installed, skipped"
done
[ -n "$asked" ] || exit 3

out=$(mktemp -d) tree=$out/tree pids=
tidy() {
  for pid in $pids; do kill -- "-$pid" 2>/dev/null; done   # each agent leads its own process group
  git worktree remove --force "$tree" 2>/dev/null
  rm -rf "$out"
}
trap tidy EXIT
trap 'exit 1' INT TERM HUP
git worktree add -q --detach "$tree" HEAD || exit 1
git diff --binary HEAD > "$out/patch"
[ ! -s "$out/patch" ] || git -C "$tree" apply "$out/patch" || exit 1
# Ignored files, such as .env, stay behind. So do nested repositories, which git lists as one folder, ignored files and all.
git ls-files -oz --exclude-standard | while IFS= read -r -d '' file; do
  case "$file" in */) echo "second: left out the nested repository $file" >&2 ;; *) printf '%s\0' "$file" ;; esac
done > "$out/untracked"
[ ! -s "$out/untracked" ] || tar --null -T "$out/untracked" -cf - | tar -xf - -C "$tree"

cat > "$out/ask" <<ASK
Review the change in this repository: run "git diff $from" and read any untracked files.
Find real bugs first, then code that can be deleted. Trace empty, huge, repeated, concurrent and hostile input.
Do not edit anything. One line per finding, worst first: path:line, what goes wrong, and for whom.
Say "unverified" where you did not confirm it. No findings is a fine answer.
ASK
set -m
for name in $asked; do
  if [ "$name" = codex ]; then
    codex exec -s read-only --ephemeral -C "$tree" - < "$out/ask" > "$out/codex" 2> "$out/codex.log" &
  else
    (cd "$tree" && exec cursor-agent -p --mode ask --trust --output-format text "$(cat "$out/ask")") < /dev/null > "$out/cursor" 2> "$out/cursor.log" &
  fi
  pids="$pids $!"
done

end=$((SECONDS + ${SECOND_LIMIT:-300}))
set -- $asked
for pid in $pids; do
  while kill -0 "$pid" 2>/dev/null && [ $SECONDS -lt $end ]; do sleep 0.5; done
  if kill -0 "$pid" 2>/dev/null; then state="ran out of time"; else wait "$pid"; code=$?; state="finished"; [ $code = 0 ] || state="failed ($code): $(tail -n 1 "$out/$1.log")"; fi
  echo "== $1 $state"
  cat "$out/$1"
  shift
done
