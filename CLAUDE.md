# Slop Box

## Keep writing short

Applies to everything written here: the docs (README, CONTRIBUTING, GAME_CONTRACT, PLAN), UI text on the hub and admin pages, error and log messages, and code comments.

- **Say it once.** Don't restate a heading, a table or another section. Link to it.
- **Lead with the point.** No preambles like "This section explains…" or "Note that…".
- **Short words, short sentences, one idea per bullet.** Cut filler: "just", "simply", "in order to", "actually", "basically", and "right away" or "straight away" when they add nothing.
- **Say what to do, not how it works,** unless the reader needs the mechanism. Explain a mechanism in one place only.
- **UI text is a label or a few words.** An explanation gets one short sentence. Players read it from across the room.
- **Don't let docs grow.** When a fact changes, replace the old sentence; don't add a caveat beside it. Trim what you touch.
- **Shorter, never vaguer.** Keep every command, value, warning and decision.
- Check `hub/test.js` before rewording UI text, because some tests match exact strings.
