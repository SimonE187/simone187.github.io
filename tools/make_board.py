#!/usr/bin/env python3
"""
make_board.py - turn a Gerber zip (or folder) into a board folder for the design viewer.

Usage:
    python3 tools/make_board.py path/to/gerbers.zip design/myboard/board --radius 5

Needs Node.js (for npx). It runs the tracespace CLI to render each layer as SVG,
renames the files to simple names, and writes layers.json. It also counts the drill
hits and marks negative layers (Altium internal planes, .GP1/.GP2) so the viewer
can draw them the right way round. Your blocks.json lives one folder up and is
never touched, so you can re-run this after a board revision.

Options:
    --radius MM     corner radius of the board outline in mm (default: read from the outline Gerber)
    --name NAME     board name shown in the viewer (default: output folder's parent name)
    --finish gold|silver   colour of exposed pads (ENIG = gold, HASL = silver); the page names the finish only
                           when it's given here, otherwise pads are drawn gold and no finish is claimed
    --mask COLOR    solder mask colour, e.g. "#1d5a2c" (green), "#1a2f6b" (blue)

Set TRACESPACE=/path/to/tracespace to use a locally installed CLI instead of npx.
"""
import argparse, json, math, os, re, shutil, subprocess, sys, tempfile, zipfile
from pathlib import Path

KEEP = {"copper", "soldermask", "silkscreen", "drill", "outline"}
LABELS = {
    ("top", "copper"): "Top copper",
    ("bottom", "copper"): "Bottom copper",
    ("top", "soldermask"): "Top mask",
    ("bottom", "soldermask"): "Bottom mask",
    ("top", "silkscreen"): "Top silkscreen",
    ("bottom", "silkscreen"): "Bottom silkscreen",
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("gerbers")
    ap.add_argument("out")
    ap.add_argument("--radius", type=float, default=None,
                    help="corner radius in mm; worked out from the outline Gerber if left out")
    ap.add_argument("--name")
    ap.add_argument("--finish", choices=["gold", "silver"], default=None)
    ap.add_argument("--mask", default="#1d5a2c")
    a = ap.parse_args()

    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp())
    src = work / "src"
    render = work / "render"
    src.mkdir()
    render.mkdir()

    g = Path(a.gerbers)
    if g.is_file() and g.suffix.lower() == ".zip":
        with zipfile.ZipFile(g) as z:
            for info in z.infolist():
                name = Path(info.filename).name
                if info.is_dir() or not name or name.startswith("."):
                    continue
                (src / name).write_bytes(z.read(info))
    elif g.is_dir():
        for f in g.iterdir():
            if f.is_file():
                shutil.copy(f, src / f.name)
    else:
        sys.exit("gerbers must be a .zip or a folder")

    files = sorted(str(f) for f in src.iterdir() if f.suffix.lower() not in {".txt", ".pdf", ".csv"})
    tool = os.environ.get("TRACESPACE")
    cmd = ([tool] if tool else ["npx", "--yes", "@tracespace/cli@4.2.8"]) + ["-B", f"--out={render}"] + files
    print("Running:", " ".join(cmd[:4]), "...")
    subprocess.run(cmd, check=True)

    def is_negative(path):
        try:
            head = Path(path).read_text(errors="ignore")[:20000]
        except OSError:
            return False
        return "FilePolarity,Negative" in head or "%IPNEG" in head

    def drill_hits(path):
        n, body = 0, False
        for line in Path(path).read_text(errors="ignore").splitlines():
            line = line.strip()
            if line in ("%", "M95"):
                body = True
                continue
            if body and re.match(r"^(G0[01])?[XY][+-]?\d", line):
                n += 1
        return n

    def min_track(path):
        """Smallest round aperture used to draw a track (D01) outside regions, in the file's units."""
        apers, cur, region, best, unit = {}, None, False, None, "mm"
        for line in Path(path).read_text(errors="ignore").splitlines():
            if "%MOIN" in line: unit = "in"
            m = re.match(r"%ADD(\d+)C,([\d.]+)", line)
            if m: apers[m.group(1)] = float(m.group(2)); continue
            if line.startswith("G36"): region = True
            if line.startswith("G37"): region = False
            m = re.search(r"(?:^|[^\d])D0*(\d{2,})\*", line)
            if m and int(m.group(1)) >= 10: cur = m.group(1)
            if "D01" in line and not region and cur in apers and apers[cur] > 0:
                best = apers[cur] if best is None else min(best, apers[cur])
        if best is None: return None
        return best * (25.4 if unit == "in" else 1)

    def min_drill(path):
        best, unit = None, "mm"
        for line in Path(path).read_text(errors="ignore").splitlines():
            if line.startswith("INCH"): unit = "in"
            m = re.match(r"T\d+(?:F\d+S\d+)?C([\d.]+)", line.strip())
            if m:
                d = float(m.group(1)) * (25.4 if unit == "in" else 1)
                if d > 0: best = d if best is None else min(best, d)
        return best

    def corner_radius(path):
        """most common arc radius in the outline Gerber (rounded corners), else 0"""
        text = Path(path).read_text(errors="ignore")
        m = re.search(r"%FSLAX(\d)(\d)Y", text)
        dec = int(m.group(2)) if m else 6
        scale = (25.4 if "%MOIN" in text else 1) / 10 ** dec
        radii = []
        for line in text.splitlines():
            if re.search(r"G0?[23]", line) or ("I" in line and "J" in line and "D01" in line):
                i = re.search(r"I(-?\d+)", line); j = re.search(r"J(-?\d+)", line)
                if i or j:
                    radii.append(round(math.hypot(int(i.group(1)) if i else 0, int(j.group(1)) if j else 0) * scale, 2))
        if not radii:
            return 0.0
        return max(set(radii), key=radii.count)

    tracks, drills = [], []
    srcmap = {Path(f).name: f for f in files}
    holes = 0
    neg = []

    # tracespace names outputs <original>.<side>.<type>.svg
    rendered = []
    for f in sorted(render.glob("*.svg")):
        m = re.match(r"(.+)\.(top|bottom|inner|all)\.([a-z]+)\.svg$", f.name)
        if m and m.group(3) in KEEP:
            rendered.append((m.group(1), m.group(2), m.group(3), f))

    # clear old layer files (other files in the folder are kept)
    for old in out.glob("*.svg"):
        old.unlink()

    layers, inner_n, drill_n = [], 0, 0
    order = {"top": 0, "inner": 1, "bottom": 2, "all": 3}
    rendered.sort(key=lambda r: (order[r[1]], r[0]))
    for orig, side, kind, f in rendered:
        if kind == "copper" and side == "inner":
            inner_n += 1
            name, label = f"inner{inner_n}-copper.svg", f"Inner {inner_n}"
        elif kind == "drill":
            drill_n += 1
            name, label = f"drill-{drill_n}.svg", "Drills"
        elif kind == "outline":
            name, label = "outline.svg", "Outline"
        else:
            name, label = f"{side}-{kind}.svg", LABELS.get((side, kind), f"{side} {kind}")
        shutil.copy(f, out / name)
        entry = {"file": name, "type": kind, "side": side, "label": label, "source": orig}
        if kind == "drill" and orig in srcmap:
            holes += drill_hits(srcmap[orig])
            d = min_drill(srcmap[orig])
            if d: drills.append(d)
        if kind == "copper" and orig in srcmap:
            t = min_track(srcmap[orig])
            if t: tracks.append(t)
        if kind == "copper" and orig in srcmap and is_negative(srcmap[orig]):
            entry["negative"] = True
            neg.append(orig)
        layers.append(entry)
        print(f"  {orig:45s} -> {name}")

    radius = a.radius
    if radius is None:
        outl = [srcmap[r[0]] for r in rendered if r[2] == "outline" and r[0] in srcmap]
        radius = corner_radius(outl[0]) if outl else 0.0
        print(f"Corner radius from the outline: {radius} mm (override with --radius)")
    cfg = {
        "name": a.name or out.resolve().parent.parent.name,
        "corner_radius_mm": radius,
        "finish": a.finish or "gold",
        "finish_stated": bool(a.finish),
        "mask_color": a.mask,
        "holes": holes,
        "min_track_mm": round(min(tracks), 3) if tracks else None,
        "min_drill_mm": round(min(drills), 3) if drills else None,
        "layers": layers,
    }
    (out / "layers.json").write_text(json.dumps(cfg, indent=2))
    shutil.rmtree(work, ignore_errors=True)
    print(f"Done: {len(layers)} layers written to {out}")
    print(f"Board facts: {len([l for l in layers if l['type']=='copper'])} copper layers, {holes} holes, "
          f"min track {cfg['min_track_mm']} mm, min drill {cfg['min_drill_mm']} mm"
          + (f", negative layers: {', '.join(neg)}" if neg else ""))


if __name__ == "__main__":
    main()
