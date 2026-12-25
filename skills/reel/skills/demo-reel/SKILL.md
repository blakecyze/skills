---
name: demo-reel
description: "Use when asked to record, film, or make a demo video, product clip, screen recording, walkthrough, or GIF of a web page or app for a post, README, or landing page. Also when a recording has a jumpy or unnatural cursor, dropped frames, bouncy zooms, or looks tiny. Films a storyboard frame by frame, then checks the result. Not for before/after comparisons of a UI (wipe), or diagnosing an animation (flow-motion)."
argument-hint: "[url] [what to show]"
---

# Demo reel

A clip shows one thing happening. Write it as a storyboard, film it, look at the sheet, and fix the storyboard.

```
node <skill>/scripts/reel.mjs story.json --draft
node <skill>/scripts/reel.mjs story.json --out <where the user wants it>.mp4 [--gif] [--webm]
```

```json
{ "url": "http://localhost:3000", "for": "readme", "steps": [
  { "click": "text=New note" },
  { "zoom": "#dialog" },
  { "type": "Great crested grebe", "into": "#title" },
  { "click": "#save" },
  { "zoom": "out" },
  { "hover": "text=Great crested grebe", "hold": 900 } ] }
```

`<skill>` is this file's folder. Needs Node 22, ffmpeg, and any Chromium browser; installs nothing. `--help` lists every step and setting. Keep the storyboard in the temp folder unless the user wants it kept.

## Work

1. **Say in one sentence what the viewer should see happen.** If it needs "and", it is two clips. Aim for 6 to 15 seconds.
2. **Set the scene off camera.** Use `before` to sign in, dismiss banners, and open the right view, and `hide` for dev badges. Film real or believable data, never lorem ipsum or a customer's private details. Steps really click: point it at a local or test copy when a step would send, buy, or delete something.
3. **Open on the interesting state.** Frame one is the thumbnail, so set `start` to rest the cursor on empty space, and move it away from anything it would leave hovered. Use `entrance` only when the opening animation is the subject.
4. **Draft, then open the sheet it names.** Red dots are the cursor's path, one per frame. Fix what it reports and what you can see, and draft again. Each problem is usually one line of the storyboard.
5. **Film the final** once the draft is right, open that sheet too, and hand over the file. Do not post or upload it anywhere.

| Report or sheet | Fix |
|---|---|
| The cursor interacts with nothing | Remove that step, or aim at something that responds |
| Text is too small | Zoom to what is being used, or set `viewport` narrower. For a phone feed set `"for": "post", "size": "1080x1350"` and a viewport of the same shape, such as `480x600` |
| Result appears outside the zoom | `"zoom": "out"` before the click that causes it, or zoom to the result |
| Nothing moves | Cut the `wait`, or shorten `hold` |
| Out of frame while acting | Zoom out before the cursor travels |
| Pointer is over something else | Close what covers the target, or choose a point with `at` |

## Taste

- One zoom, or two, each to the thing about to be used. A zoom starts together with the step after it, so the camera and hand move as one.
- Let the result sit for about a second, then end. Use `loop` for a README or landing page, where the clip repeats.
- Leave captions off unless the action cannot be understood in silence. Then five words at most.
- Pick the background from the product's own colours, quieter than the page. Leave the cursor speed alone.
- `"show": true` on a shortcut, because nobody can see a key being pressed.

## Limits

The page runs on a stopped clock, so nothing drops, and network waiting is cut out of the film: do not present the clip as a measure of speed. Streamed responses, animated GIFs, and frames from other sites keep real time and look too fast. Steps cannot reach inside an iframe by selector; use `[x, y]`. Browser-native drag and drop cannot be filmed. `reel.mjs check <video>` examines any existing recording for choppy motion, dead time, a blank opening, length, and size, from its pixels alone. It cannot follow the cursor in a clip it did not film, so watch for that on the sheet.

## Report

The file, its length and size, what it shows, and anything the check still flags. Say it was filmed from a script, and mention any network wait removed.
