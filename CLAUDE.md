# Slop Box

## Check every change for a notice

After any change here, decide whether game repos must act on it, and tell the user which and why.

- **Game rules go in GAME_CONTRACT.md only.** Other docs link to them. Add new rules at the end, so rule numbers don't change.
- **Send one** if existing games must change: a new or changed rule, route, token, label, workflow input or shared template file.
- **Don't** for hub-only changes: styling, the admin page, wording, one game's entry.
- **If needed,** write `notices/<date>-<topic>.md` in the same branch. See [Sending a notice](CONTRIBUTING.md#when-the-rules-change).
- **Never run `send-notice.js` without `--dry-run` unless the user asks.** It opens issues in other people's repos.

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
