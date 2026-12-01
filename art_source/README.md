# Art source

Logo drafts for the Slop Box favicon. The live icon is [`hub/public/icon.svg`](../hub/public/icon.svg).
It is `08-edited-slop.svg` with the Inkscape metadata stripped and the drawing centred.
The PNG and ICO icons next to it in `hub/public/` are rendered from it (see “Re-rendering the icons” below).
Nothing in this folder is served or built.

All files are hand-written 64×64 SVGs that use the hub palette: greens `#00da75` / `#14ff92` /
`#00c46a` / `#009952`, and violets `#605be5` / `#4a45d2` / `#3a35a8` / `#8f8bff`.

| File | What it is |
| --- | --- |
| `00-recolored-original.svg` | The original box face, recolored green and violet. |
| `01-melting-left.svg` | A closed isometric box whose left half melts into drips and a puddle. |
| `02-melting-right.svg` | The same box, mirrored so the right half melts. |
| `03-open-box-melting-flap.svg` | An open box: the back flap stands up, the front flap flops forward and melts. |
| `04a-violet-inside.svg` | Like 03, but the inside of the box is violet. |
| `04b-violet-torn-tape.svg` | Like 03, with torn violet tape on both flaps. |
| `04c-violet-slop-inside.svg` | Like 03, filled with violet slop, with one drip over the rim. |
| `05a`–`05c` `heavy-slop-*.svg` | The box doesn't melt; slop covers most of it (overflow, eruption, flood). |
| `06a`–`06c` `slop-streams-*.svg` | The box doesn't melt; slop pours down the sides in streams (overflow, eruption, flood). |
| `07-overflow-less-slop.svg` | A low slop mound, two drips on the left, one off the front flap, and puddles on the floor. |
| `08-edited-slop.svg` | **Current icon.** The user's hand edit of 07 in Inkscape. |
| `09-melting-right-tape-down-side.svg` | Like 02, with the lid tape continuing over the edge and down the solid side, ending torn. |
| `10-heavy-slop-flood-perspective.svg` | 05c redone with the flood puddle lying flat on the isometric floor. |
| `variants-abcd.png` | Comparison sheet: A = 08, B = 04a, C = 09, D = 10, each at large size plus 64, 32 and 16px. |

## Editing

[Inkscape](https://inkscape.org) opens these files directly.

- **Isometric grid:** add an axonometric grid in Document Properties → Grids, with both angles at
  26.57°. That matches the 2:1 slopes used here.
- **Puddles in 07:** they sit inside a `matrix(1 0.5 1 -0.5 28 60)` group, which lays them flat on the
  floor. Edit them inside that group to keep the perspective.
- **Saving:** use File → Save As → **Optimized SVG** or **Plain SVG**. The default Inkscape SVG
  adds a lot of editor metadata to a favicon.

## Re-rendering the icons

After changing `hub/public/icon.svg`, regenerate these files in `hub/public/` with Inkscape:

| File | Used by | How |
| --- | --- | --- |
| `icon-192.png`, `icon-512.png` | Android home screen, install prompts | Export `icon.svg` at 192 and 512px, transparent. |
| `icon-maskable-512.png` | Android adaptive icons (circle or squircle mask) | Background `#181b21`, drawing at about 62% of the square so the mask never clips it. |
| `apple-touch-icon.png` | iPhone/iPad home screen | 180px, background `#181b21` (iOS shows transparency as black), drawing at about 80%. |
| `favicon.ico` | Browsers and TVs that ask for `/favicon.ico` | 16, 32 and 48px PNGs packed into one ICO. |

```sh
inkscape icon.svg --export-type=png --export-width=512 --export-filename=icon-512.png
```
