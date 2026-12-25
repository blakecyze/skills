set -e
git init -q -b main . && git add -A && git commit -qm "Harbour Tides"
bump() { sed -i.bak "s/tides-v$1/tides-v$2/" public/sw.js && rm public/sw.js.bak; }
change() { echo "// $1" >> src/components/tide-list.ts; git commit -qam "$1"; }
change "Show next tide first"
bump 1 2; git commit -qam "Bump service worker cache, users were stuck on the old build"
change "Round heights to one decimal"
bump 2 3; git commit -qam "Bump service worker cache again, forgot last release"
sed -i.bak 's/1147/1149/' src/generated/tides.ts && rm src/generated/tides.ts.bak && git commit -qam "Fix evening tide for Halifax"
git revert --no-edit HEAD >/dev/null
sed -i.bak 's/1147/1149/' scripts/generate-tides.mjs && rm scripts/generate-tides.mjs.bak && node scripts/generate-tides.mjs && git commit -qam "Fix evening tide in the generator, hand edits get overwritten"
change "Add moon phase label"
bump 3 4; git commit -qam "Bump sw cache for release"
