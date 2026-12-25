# Access

`plumb` measures contrast, target size, and whether focus shows. The rest needs a pass by hand. Do it on the running page, along the path a person would take.

## Keyboard path

1. Tab from the top. Every control is reached, in reading order, and nothing hidden or off screen takes focus.
2. Enter and Space work on buttons, Enter on links, arrows inside tabs, menus, and radio groups.
3. A dialog takes focus when it opens, keeps Tab inside, closes on Escape, and returns focus to what opened it. `<dialog>` with `showModal()` keeps the page behind it out of reach and handles Escape.
4. After something is deleted or submitted, focus lands somewhere sensible. If the focused element vanished, focus fell to the top of the page.

Press through it with `--before "press Tab; press Tab; press Enter"` and look at the first picture on the sheet.

## Names

- Use the native element first. `<button>`, `<a href>`, `<label>`, `<fieldset>`, `<details>` bring name, role, and keyboard for free. A `div` with `role=button` brings only the role.
- An icon-only control needs a name (`aria-label`), and the name says the action: "Close", not "X icon".
- Visible text belongs in the name. A button reading "Send" labelled "Submit form" cannot be used by voice.
- A placeholder is not a label. It disappears when typing starts.
- Tie an error to its field with `aria-describedby`, and set `aria-invalid`. Colour alone does not say what is wrong.
- Announce results that appear away from focus with `role=status`, which must be in the page before the text arrives. Reserve `role=alert` for trouble.

Read the real names in the browser's accessibility tree. Source is a guess, because components rename things.

## Zoom and text size

- Zoom to 400% at 1280 wide is the same as a 320 px screen: run `--sizes 320x640`. Nothing may scroll sideways except tables, code, and maps.
- Never set `user-scalable=no` or `maximum-scale=1`.
- Size text in `rem`, so a person's own text size works. Fluid type needs a `rem` part: `clamp(1rem, 0.8rem + 1vw, 1.5rem)`.
- Leave room for longer words. German runs about a third longer than English.

A pass here is a list of what was tried. It is not a statement that the page meets WCAG.
