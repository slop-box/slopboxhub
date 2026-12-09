# Art source

Logo drafts for the Slop Box favicon. Nothing here is served or built.
The live icon, [`hub/public/icon.svg`](../hub/public/icon.svg), is `08-edited-slop.svg` without Inkscape metadata, centred.
The PNG and ICO icons beside it are rendered from it ([Re-rendering the icons](#re-rendering-the-icons)).

All are hand-written 64×64 SVGs in the hub palette: greens `#00da75` / `#14ff92` /
`#00c46a` / `#009952`, and violets `#605be5` / `#4a45d2` / `#3a35a8` / `#8f8bff`.

| File | What it is |
| --- | --- |
| `00-recolored-original.svg` | The original box face, recolored green and violet. |
| `01-melting-left.svg` | A closed isometric box whose left half melts into drips and a puddle. |
| `02-melting-right.svg` | The same box, mirrored so the right half melts. |
| `03-open-box-melting-flap.svg` | An open box: back flap up, front flap flopped forward and melting. |
| `04a-violet-inside.svg` | Like 03, but the inside of the box is violet. |
| `04b-violet-torn-tape.svg` | Like 03, with torn violet tape on both flaps. |
| `04c-violet-slop-inside.svg` | Like 03, filled with violet slop, with one drip over the rim. |
| `05a`–`05c` `heavy-slop-*.svg` | The box doesn't melt; slop covers most of it (overflow, eruption, flood). |
| `06a`–`06c` `slop-streams-*.svg` | The box doesn't melt; slop pours down the sides in streams (overflow, eruption, flood). |
| `07-overflow-less-slop.svg` | A low slop mound, two drips on the left, one off the front flap, puddles on the floor. |
| `08-edited-slop.svg` | **Current icon.** The user's hand edit of 07 in Inkscape. |
| `09-melting-right-tape-down-side.svg` | Like 02, with the lid tape running down the solid side, ending torn. |
| `10-heavy-slop-flood-perspective.svg` | 05c with the flood puddle flat on the isometric floor. |
| `variants-abcd.png` | Comparison sheet: A = 08, B = 04a, C = 09, D = 10, large and at 64, 32 and 16px. |

## Editing

Use [Inkscape](https://inkscape.org).

- **Isometric grid:** Document Properties → Grids → axonometric, both angles 26.57° (the 2:1 slopes used here).
- **Puddles in 07:** edit them inside their `matrix(1 0.5 1 -0.5 28 60)` group, which lays them flat on the floor.
- **Saving:** File → Save As → **Optimized SVG** or **Plain SVG**. Inkscape SVG bloats a favicon with editor metadata.

## Re-rendering the icons

After changing `hub/public/icon.svg`, regenerate these in `hub/public/`:

| File | Used by | How |
| --- | --- | --- |
| `icon-192.png`, `icon-512.png` | Android home screen, install prompts | Export `icon.svg` at 192 and 512px, transparent. |
| `icon-maskable-512.png` | Android adaptive icons (circle or squircle mask) | Background `#181b21`, drawing at about 62% so the mask never clips it. |
| `apple-touch-icon.png` | iPhone/iPad home screen | 180px, background `#181b21` (iOS shows transparency as black), drawing at about 80%. |
| `favicon.ico` | Browsers and TVs that ask for `/favicon.ico` | 16, 32 and 48px PNGs packed into one ICO. |

```sh
inkscape icon.svg --export-type=png --export-width=512 --export-filename=icon-512.png
```
