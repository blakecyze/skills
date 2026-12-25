# Reel

Record a polished product clip of a web page from a script. Every frame is photographed on a stopped clock, so nothing drops, however slow the page or the laptop.

## Install

```bash
npx skills@latest add blakecyze/skills --skill demo-reel
```

Claude Code can install the library with `/plugin marketplace add blakecyze/skills` followed by `/plugin install reel@cyze`.

## Use

```text
$demo-reel http://localhost:3000 show someone adding a note, for the README
```

[The skill](skills/demo-reel/SKILL.md) writes a short storyboard, films a draft, reads the contact sheet, fixes the storyboard, and films the final.

- **Cursor.** Drawn as vectors. It eases along a slight curve, takes longer to reach small targets, and settles before it presses. Real mouse events follow the same path, so hover states are the page's own.
- **Camera.** Zooms ease in and out and cannot bounce. The page is captured above its final size, so zoomed text stays sharp up to `maxZoom`.
- **Check.** Reports clicks that change nothing, covered targets, text too small for where the clip will be seen, dead time, a blank first frame, and files over the platform's limit.

Output is H.264 MP4, with optional GIF and WebM. Needs Node 22, ffmpeg, and any Chromium browser.

## Test

```bash
node --test tests/demo-reel/*.mjs
```

MIT. See [LICENSE](LICENSE).
