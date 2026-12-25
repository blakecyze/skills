set -e
hold=$(mktemp -d) && mv base branch "$hold/"
cp -R "$hold/base/." . && git init -q -b main . && git add -A && git commit -qm "Join events"
git checkout -qb waitlist && cp -R "$hold/branch/." . && git add -A && git commit -qm "Add waitlist"
rm -rf "$hold"
