#!/usr/bin/env python3
"""
build_project.py - build everything the design viewer needs for one project, in one go.

KiCad project (board and/or schematic):
    python3 tools/build_project.py --kicad ~/kicad/scope/scope.kicad_pro --out design/oscilloscope

Board from another tool (Altium, EasyEDA, ...) plus a KiCad schematic, or none:
    python3 tools/build_project.py --gerbers tscu-gerbers.zip --pos tscu-pos.csv \\
        --schematic ~/kicad/tscu/tscu.kicad_sch --out design/tscu

Schematic only:
    python3 tools/build_project.py --schematic ~/kicad/scope/scope.kicad_sch --out design/oscilloscope

What it writes into --out:
    board/       layer SVGs, layers.json (make_board.py) and parts.json (make_parts.py)
    schematic/   sheet SVGs and sheets.json (make_schematic.py)
    blocks.json  only if it doesn't exist yet: a starter file with one block per top-level sheet.
                 Your edits to blocks.json are never overwritten.
    part-areas.json  only if it doesn't exist yet (boards only): an empty file for the hover areas you
                 draw by hand with ?edit. Never overwritten either.

Needs: Python 3.8+, Node.js (for the Gerber renderer, run through npx), and KiCad's kicad-cli
for anything KiCad. Options --radius / --finish / --mask are passed on to make_board.py.
"""
import argparse, json, re, shutil, subprocess, sys, tempfile, zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from kicad_sexpr import parse, kids, kid  # noqa: E402


def run(cmd):
    print("  $", " ".join(str(c) for c in cmd))
    r = subprocess.run([str(c) for c in cmd], capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"Command failed:\n{r.stdout}\n{r.stderr}")
    return r.stdout


def board_layers(pcb):
    """copper layers in use plus mask, silkscreen and outline, by KiCad's canonical names"""
    root = parse(pcb.read_text(encoding="utf-8"))
    names = [l[1] for l in kid(root, "layers")[1:] if isinstance(l, list) and len(l) > 1]
    copper = [n for n in names if n.endswith(".Cu")]
    extra = [n for n in names if n in ("F.Mask", "B.Mask", "F.Silkscreen", "B.Silkscreen", "F.SilkS", "B.SilkS", "Edge.Cuts")]
    return copper + extra


def export_kicad_board(cli, pcb, dest):
    dest.mkdir(parents=True, exist_ok=True)
    run([cli, "pcb", "export", "gerbers", "--use-drill-file-origin", "-l", ",".join(board_layers(pcb)), "-o", str(dest) + "/", pcb])
    run([cli, "pcb", "export", "drill", "--drill-origin", "plot", "--excellon-separate-th", "-o", str(dest) + "/", pcb])


def starter_blocks(out):
    sheets_file = out / "schematic" / "sheets.json"
    blocks = []
    if sheets_file.exists():
        data = json.loads(sheets_file.read_text())
        root = next(s for s in data["sheets"] if s["id"] == data["root"])
        # in reading order of the top-level sheet: column by column (left to right), top to bottom in each
        for c in sorted(root.get("children", []), key=lambda c: (round(c["rect"][0] / 10), c["rect"][1])):
            blocks.append({"id": c["id"].replace("_", "-"), "title": c["name"].replace("_", " "),
                           "text": "",
                           "schematic": [{"sheet": c["id"]}]})
    if not blocks:
        blocks.append({"id": "example", "title": "Example block",
                       "text": "Draw this block's area with the block helper (add ?edit to the page address).",
                       "board": [{"side": "top", "rect": [5, 5, 20, 15]}]})
    return blocks


def match_refs(out):
    """KiCad's schematic wants every reference to end in a number, so a part named "CAN" or "AIR+" on the board is
    "CAN1" or "AIR+1" in the sheets. Give the sheets the board's names, so the two are one part on the page."""
    parts_file, sheets_file = out / "board" / "parts.json", out / "schematic" / "sheets.json"
    if not (parts_file.exists() and sheets_file.exists()):
        return
    board = {p["ref"] for p in json.loads(parts_file.read_text(encoding="utf-8"))}
    data = json.loads(sheets_file.read_text(encoding="utf-8"))
    parts = [p for s in data["sheets"] for p in s.get("parts", [])]
    drawn, renamed = {p["ref"] for p in parts}, []
    for p in parts:
        short = p["ref"][:-1]
        if p["ref"] not in board and p["ref"].endswith("1") and short in board and short not in drawn:
            renamed.append(p["ref"]); p["ref"] = short
    if renamed:
        sheets_file.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
        print(f"\n{len(renamed)} parts renamed to match the board: {', '.join(sorted(renamed))}")
    now = {p["ref"] for p in parts}
    for label, odd in (("the board", board - now), ("the schematic", now - board)):
        if odd:
            print(f"  only on {label}: {', '.join(sorted(odd))}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="the project's design folder, e.g. design/tscu")
    ap.add_argument("--kicad", help="KiCad project (.kicad_pro); uses the .kicad_pcb and .kicad_sch next to it")
    ap.add_argument("--gerbers", help="Gerber zip or folder from any EDA tool")
    ap.add_argument("--pos", help="pick-and-place / position CSV, or a .kicad_pcb")
    ap.add_argument("--schematic", help="top-level .kicad_sch")
    ap.add_argument("--kicad-cli", default="kicad-cli")
    ap.add_argument("--radius", type=float)
    ap.add_argument("--finish", choices=["gold", "silver"])
    ap.add_argument("--mask")
    ap.add_argument("--name")
    ap.add_argument("--mfr-field", action="append", default=[], help="schematic symbol field with the part number")
    ap.add_argument("--value", action="append", default=[], metavar="PART=VALUE", help="value for every part with this part number")
    ap.add_argument("--imported", action="store_true",
                    help="the KiCad files were imported from another tool: outlines from pads and silkscreen, part numbers instead of library names")
    ap.add_argument("--svg-light", help="folder of SVGs from KiCad's Plot dialog (Portfolio light theme), used instead of kicad-cli")
    a = ap.parse_args()

    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp())
    gerbers, pos, sch = a.gerbers, a.pos, a.schematic

    if a.kicad:
        pro = Path(a.kicad).expanduser().resolve()
        pcb, root_sch = pro.with_suffix(".kicad_pcb"), pro.with_suffix(".kicad_sch")
        if not shutil.which(a.kicad_cli):
            sys.exit("kicad-cli not found. It comes with KiCad; pass --kicad-cli /path/to/kicad-cli if it isn't on your PATH.")
        if pcb.exists() and not gerbers:
            print("Exporting Gerbers and drill files from", pcb.name)
            export_kicad_board(a.kicad_cli, pcb, work / "gerbers")
            gerbers = work / "gerbers"
            pos = pos or pcb
        if root_sch.exists() and not sch:
            sch = root_sch

    py = sys.executable
    if gerbers:
        print("\nBoard")
        cmd = [py, HERE / "make_board.py", gerbers, out / "board"]
        for opt in ("radius", "finish", "mask", "name"):
            if getattr(a, opt) is not None:
                cmd += ["--" + opt, getattr(a, opt)]
        print(run(cmd).strip().splitlines()[-1])
    if pos:
        print("\nParts")
        print(run([py, HERE / "make_parts.py", pos, out / "board" / "parts.json"] + (["--imported"] if a.imported else [])).strip())
    if sch:
        print("\nSchematic")
        cmd = [py, HERE / "make_schematic.py", sch, out / "schematic", "--kicad-cli", a.kicad_cli]
        for f in a.mfr_field:
            cmd += ["--mfr-field", f]
        for v in a.value:
            cmd += ["--value", v]
        if a.imported:
            cmd.append("--imported")
        if a.svg_light:
            cmd += ["--svg-light", Path(a.svg_light).expanduser()]
        out_s = run(cmd)
        print("\n".join(l for l in out_s.splitlines() if not l.startswith("Running")))
    match_refs(out)
    if not (gerbers or sch):
        sys.exit("Nothing to build: give --kicad, --gerbers or --schematic.")

    areas = out / "part-areas.json"
    if gerbers and not areas.exists():
        areas.write_text("{}\n")
        print(f"\nWrote an empty {areas}; fill it from the page with ?edit if a part's hover area is wrong.")
    blocks = out / "blocks.json"
    if not blocks.exists():
        blocks.write_text(json.dumps(starter_blocks(out), indent=2, ensure_ascii=False) + "\n")
        print(f"\nWrote a starter {blocks}; edit the titles and text.")
    else:
        print(f"\nKept your {blocks}.")
    shutil.rmtree(work, ignore_errors=True)
    rel = out.as_posix().rstrip("/") + "/"
    if not rel.startswith("/"):
        rel = "/" + rel
    print(f'\nDone. In the project\'s file in _projects/ (path from the site root):\n  design: {rel}')


if __name__ == "__main__":
    main()
