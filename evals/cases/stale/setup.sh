set -e
node scripts/build.mjs
git init -q . && git add -A && git commit -qm "Basket page"
sed -i.bak 's/--checkout: #2f6fed/--checkout: #1f9d55/' src/tokens.css && rm src/tokens.css.bak
git commit -qam "Make the checkout button green"
