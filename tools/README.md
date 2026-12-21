# Design tools

These scripts turn a project's design files into the data behind the design viewer on its project page: the schematic sheets as SVG, the board layers, and the parts. They run on a computer, not on GitHub; what they write is plain SVG and JSON that gets committed under `design/<project>/`.

Jekyll leaves this folder out of the published site (`exclude` in `_config.yml`). The KiCad and Altium sources and the Gerbers stay out of the repository; only the generated `design/` folders go in.

So far Claude runs these. What you do yourself is one export from KiCad (step 2), and placing hover areas and writing text in the browser (steps 5 and 6).

---

## 1. What the tools need

- **Python 3.8 or newer.** No extra packages.
- **Node.js**, for boards only: `make_board.py` renders the Gerbers with `@tracespace/cli` through `npx`.
- **KiCad's `kicad-cli`**, only for the fully automatic KiCad route (`--kicad`). Without it, use the Plot export in step 2.

## 2. Export the schematic from KiCad

Install the site's colour theme once: copy `tools/kicad-themes/portfolio-light.json` into KiCad's colors folder (`~/.config/kicad/10.0/colors/` on Linux, `%APPDATA%\kicad\10.0\colors\` on Windows). A theme in that folder is only used where you pick it, so the editor keeps its own colours.

Then in the Schematic Editor: *File → Plot*, format **SVG**, colour theme **Portfolio light**, **Plot drawing sheet** off, background colour off, *Plot All Pages* into a folder. One export is enough: the dark sheets are made from it by swapping each Portfolio light colour for its Portfolio dark one (`kicad-themes/portfolio-dark.json`).

## 3. Run the build

From the site's folder:

```bash
# Schematic only (the oscilloscope today)
python3 tools/build_project.py --schematic ~/Documents/Projects/OSC1000/Hardware/osc1000-rev-b/osc1000-rev-b.kicad_sch \
    --svg-light ~/Documents/Projects/site-work/scope-svg --out design/oscilloscope

# KiCad project with board and schematic (needs kicad-cli)
python3 tools/build_project.py --kicad path/to/board.kicad_pro --out design/<project>

# Board from Altium or EasyEDA, schematic from KiCad
python3 tools/build_project.py --gerbers gerbers.zip --pos pick-place.csv --schematic path/to/top.kicad_sch --out design/<project>

# Finished board imported into KiCad, showing only its top-level sheet (the TSCU)
python3 tools/build_project.py --gerbers gerbers.zip --pos board.kicad_pcb --schematic top.kicad_sch \
    --svg-light folder-with-only-the-top-sheet --imported --value "74479775233=3.3 µH" --name TSCU --out design/tscu
```

It prints what it found (sheets, groups, parts, layers) and writes:

```
design/<project>/
  schematic/sheets.json         sheet hierarchy, sheet symbols, dashed groups, parts
  schematic/<sheet>.svg         each sheet in the light theme, plus <sheet>.dark.svg
  board/layers.json, *.svg      the Gerber layers
  board/parts.json              each part's position and estimated area
  blocks.json                   chips and write-ups (a starter is written the first time)
  part-areas.json               hover areas you fixed by hand (an empty one is written the first time, boards only)
```

Running it again replaces `schematic/` and `board/` but never touches `blocks.json` or `part-areas.json`. If parts or sheets moved, check that your areas and shapes still line up.

Notes:

- **Part numbers** come from a symbol field called "Mfr. No." (MPN and a few other common names are tried too); `--mfr-field "Name"` adds another. Parts marked Do not populate show "DNP" on their card.
- **Embedded datasheets** (KiCad 9 and later) are skipped when the file is read, so they don't slow the build.
- **The SVGs are slimmed:** KiCad writes every stroke of every letter as its own path; the tool merges them. It looks the same and is about a third smaller.
- **Altium pick-and-place:** Center-X/Y is the middle of the outermost pads. Rename the drill files from `.TXT` to `.drl` and the outline from `.GM*` to `.GKO` before zipping the Gerbers (check which `.GM*` file holds the outline: for the test board it was `.GM`, and `.GKO` was empty).
- **Altium boards, better part areas:** importing the Altium project into KiCad (File → Import Non-KiCad Project → Altium Project) also gives a `.kicad_pcb` with each footprint's courtyard. Pass that as `--pos` instead of the pick-and-place file, and every part gets its real outline instead of a guess from the package name. Its coordinates match Altium's Gerbers when they're exported with the relative origin.
- **Altium schematics via KiCad:** the import keeps Altium's sheet template (border, title block, logo) as ordinary drawing items, so delete them before plotting. It also moves the Comment (often the part number) into Value and the real value into `ALTIUM_VALUE` or a field like `RESISTANCE`. For resistors, capacitors and inductors the tool uses `ALTIUM_VALUE`; for other parts (where `ALTIUM_VALUE` can be a spec, like a TVS diode's capacitance) it uses whichever field is shown next to the symbol on the sheet, other than the reference. The viewer writes resistor, capacitor and inductor values one way, with a space before the prefix and the unit added ("10 kΩ", "47 Ω", "100 nF", "6.8 µH"); the number and prefix stay as written.
- **`--imported`**, for KiCad files imported from another tool whose footprints have no proper courtyards and whose Value often holds a library name:
  - Part areas come from the pads and the silkscreen, turned with the part when it's placed at an angle. Loose pads and holes are left out.
  - Resistors and capacitors show only their value. Other parts show their "Manufacturer Part" field, except a rating like 20 MHz or 1 A, which stays the value.
- **`--value "part number=value"`** gives every part with that part number a value, when its symbol only has the part number.
- **Only the top sheet:** put only its SVG in the `--svg-light` folder. The sheets below still tell the viewer which parts belong to which block, but they aren't drawn, and a part's "Schematic" link goes to its block on the top sheet.
- **References without a number** ("CAN", "AIR+") become "CAN1" and "AIR+1" in KiCad's schematic. The build gives them the board's names again.
- **Parts must match:** a reference that's on the board and in the schematic can jump between the two; one that's only in one of them still works there.

## 4. Tidy the schematic for the web (optional, in KiCad)

The viewer reads these straight from the schematic:

- **Hierarchical sheets.** Each sheet symbol can be hovered and opened. Clear names help (`Power_Input` reads better than `Sheet3`).
- **Dashed rectangles with a title** around functional areas. Each becomes a group: hover shows its name, and a part's card names the group it's in ("Schematic, MCU · Clock").
- **The top sheet** is always called "Top level" in the breadcrumb, whatever its title block says, so every project reads the same.

## 5. blocks.json: the chips and their write-ups

Each entry is a chip under the viewer, numbered in file order, with a short write-up shown when it's selected. The build starts you with one per top-level sheet, with empty text.

```json
[
  { "id": "power-input", "title": "Power Input", "text": "…", "schematic": [ { "sheet": "power_input" } ] },
  { "id": "clock", "title": "Clock", "list": false, "text": "…", "schematic": [ { "sheet": "mcu", "group": "Clock" } ] },
  { "id": "barrier", "title": "Isolation barrier", "text": "…", "board": [ { "side": "both", "poly": [[55, 0], [61, 0], [61, 68], [55, 70]] } ] }
]
```

- `{ "sheet": "<id>" }` uses a whole sheet and everything below it. On the board, all of its parts light up. Sheet ids are in `schematic/sheets.json` (the sheet names in lower case, e.g. `analog_fe_cha`).
- `{ "sheet": "<id>", "group": "<title>" }` uses one dashed group. The title matches on its start, so "Gain stage" finds "Gain stage ×2 / ×4".
- `"board": [ … ]` is a hand-drawn area on the board, in mm from the board's top-left as seen from the top. `side` is `top`, `bottom` or `both`; a shape is `"rect": [x, y, w, h]` or `"poly": [[x, y], …]`.
- `"parts": ["U1", "C3"]` adds parts by reference.
- `"list": false` gives a write-up without a chip: selecting that area shows the text, and the chip of its sheet lights up.
- `"link": "#heading"` adds a "Read more" link to a heading in the page's text.

Each block also has its own address (`/projects/oscilloscope/#power-input`) that opens the page with it selected.

## 6. The helper: `?edit`

Open the page with `?edit` on the end of the address (on a computer). Hidden areas show as dashed outlines.

- **Part areas** (boards from pick-and-place files are guessed from the package name): click a part, then drag its corners or edges, drag inside to move it, or use the round handle to rotate (R turns it 45°). Shift + drag draws a new one. Fix one passive of each footprint and press "Apply to N more with footprint X". C and V copy and paste an area; Ctrl+Z undoes. When done, press Copy under the `part-areas.json` box and replace the file with it.
- **Block shapes:** Shift + drag draws a rectangle, or "Draw polygon" and click the corners (double-click a corner to remove it). Copy the line into the block's `"board"` list.

## GitHub Pages limits

Files must be under 100 MB each and the site under 1 GB. The oscilloscope's 18 sheets in two themes are about 16 MB, and GitHub compresses SVG and JSON when it sends them (the largest sheet goes over the wire at about 220 KB).
