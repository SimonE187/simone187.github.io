#!/usr/bin/env python3
"""
make_parts.py - write parts.json (where every component sits on the board) for the design viewer.

Usage:
    python3 tools/make_parts.py board.kicad_pcb  design/myproject/board/parts.json
    python3 tools/make_parts.py board-pos.csv    design/myproject/board/parts.json

Input is either:
  - a KiCad board file (.kicad_pcb): best, it gives each part's real outline (courtyard or pads), a dot in
    its middle and its part number ("Mfr. No." and similar fields).
    Positions are measured from the drill/place file origin when the board has one set, to match
    Gerbers exported with "Use drill/place file origin" (pass --origin page if you didn't use it).
  - a pick-and-place / position CSV from KiCad, Altium or EasyEDA. Outlines are then estimated
    from the package name (e.g. 0603, SOIC-8, L10.3-W7.5) and marked "est". The viewer only uses the outline
    as a hidden hover area; where it's wrong, draw the right one on the page with ?edit (part-areas.json).

--imported is for a .kicad_pcb that KiCad imported from another tool, where the courtyards only surround the solder
pads: the outline is then the pads plus what's drawn on the silkscreen (or the drawings layer), and loose pads and
holes that the import turned into footprints are left out.

The Gerbers and the parts must use the same origin, or the parts will sit in the wrong place.
"""
import argparse, csv, io, json, math, re, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from kicad_sexpr import parse, kids, kid, prop  # noqa: E402

ALIASES = {
    "ref": ["ref", "designator", "reference", "refdes"],
    "value": ["val", "value"],
    "comment": ["comment"],  # Altium: the part name, used when Value is empty (ICs, connectors)
    "package": ["package", "footprint"],
    "x": ["posx", "mid x", "center-x(mm)", "center-x(mil)", "center-x", "x"],
    "y": ["posy", "mid y", "center-y(mm)", "center-y(mil)", "center-y", "y"],
    "rot": ["rot", "rotation"],
    "side": ["side", "layer", "tb"],
}
# footprint fields that may hold the part number (KiCad copies symbol fields onto footprints), also CSV columns
MFR_FIELDS = ["Mfr. No.", "MPN", "Manufacturer Part Number", "Manufacturer Part", "Mfr_No", "MFR#", "Part Number", "LCSC"]
ALIASES["mfr"] = [n.lower() for n in MFR_FIELDS]
CHIP = {"01005": (0.4, 0.2), "0201": (0.6, 0.3), "0402": (1.0, 0.5), "0603": (1.6, 0.8), "0805": (2.0, 1.25),
        "1206": (3.2, 1.6), "1210": (3.2, 2.5), "1812": (4.5, 3.2), "2010": (5.0, 2.5), "2512": (6.4, 3.2)}
NAMED = [(r"SOT-?223", (6.5, 7.0)), (r"SOT-?23-?[56]", (2.9, 2.8)), (r"SOT-?23|SOT-?323", (2.9, 2.4)),
         (r"TO-?263", (10.2, 15.0)), (r"TO-?252|DPAK", (6.6, 10.0)), (r"TO-?220", (10.0, 15.0)),
         (r"SMA\b|DO-?214AC", (5.2, 2.6)), (r"SMB\b|DO-?214AA", (5.3, 3.6)), (r"SMC\b|DO-?214AB", (7.9, 6.0)),
         (r"SOD-?123", (3.7, 1.6)), (r"SOD-?323", (2.6, 1.3)), (r"SOD-?523", (1.6, 0.8))]


def read_text(path):
    # UTF-16 only when the file starts with its byte-order mark: almost any file decodes as UTF-16 without an error.
    # Altium on Windows writes its older Windows encoding (cp1252) when a description has ±, µ or °.
    raw = Path(path).read_bytes()
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16")
    for enc in ("utf-8-sig", "cp1252"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1")


def num(v, default_unit="mm"):
    m = re.search(r"-?\d+(?:\.\d+)?", v or "")
    if not m:
        return None
    x = float(m.group())
    unit = (v or "")[m.end():].strip().lower() or default_unit
    if unit.startswith("mil"):
        return x * 0.0254
    if unit.startswith("in"):
        return x * 25.4
    return x


def estimate(pkg, value=""):
    """rough body size (w, h) in mm from a package / footprint name, or None"""
    s = f"{pkg} {value}"
    m = re.search(r"\b\d{4}Metric", s) and re.search(r"(\d{2})(\d{2})Metric", s)
    if m:
        return int(m.group(1)) / 10, int(m.group(2)) / 10
    m = re.search(r"L(\d+(?:\.\d+)?)-W(\d+(?:\.\d+)?)(?:.*?LS(\d+(?:\.\d+)?))?", s)
    if m:
        L, W = float(m.group(1)), float(m.group(2))
        if m.group(3):
            W = max(W, float(m.group(3)))
        return L, W
    m = re.search(r"(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)mm", s)
    if m:
        return float(m.group(1)), float(m.group(2))
    m = re.search(r"D(\d+(?:\.\d+)?)[x×_-]", s)
    if m and re.search(r"CAP|CP_|Elec", s, re.I):
        d = float(m.group(1)); return d, d
    for code, size in CHIP.items():
        if re.search(r"(?<![\d.])" + code + r"(?![\d.])", s):
            return size
    for pat, size in NAMED:
        if re.search(pat, s, re.I):
            return size
    return None


def from_csv(path):
    text = read_text(path)
    lines = [l for l in text.splitlines() if l.strip() and not l.lstrip().startswith("#")]
    # skip any preamble (Altium writes a few lines before the table)
    for i, l in enumerate(lines):
        low = l.lower()
        if any(n in low for n in ("designator", "ref")) and any(n in low for n in ("posx", "mid x", "center-x", "x")):
            lines = lines[i:]; break
    dialect = "\t" if lines[0].count("\t") > lines[0].count(",") else ","
    rows = list(csv.reader(io.StringIO("\n".join(lines)), delimiter=dialect))
    head = [h.strip().strip('"').lower() for h in rows[0]]
    col = {}
    for key, names in ALIASES.items():
        for n in names:
            if n in head:
                col[key] = head.index(n); break
    missing = [k for k in ("ref", "x", "y") if k not in col]
    if missing:
        sys.exit(f"Could not find columns {missing} in header: {head}")
    unit = "mil" if "(mil)" in head[col["x"]] else "mm"
    parts = []
    for r in rows[1:]:
        if len(r) < len(head):
            continue
        g = lambda k: r[col[k]].strip().strip('"') if k in col else ""
        side = "bottom" if g("side").lower().startswith("b") else "top"
        rot = num(g("rot")) or 0.0
        x, y = num(g("x"), unit), num(g("y"), unit)
        p = {"ref": g("ref"), "value": g("value") or g("comment"), "package": g("package"),
             "x": round(x, 3), "y": round(y, 3), "rot": rot, "side": side}
        if g("mfr"):
            p["mfr"] = g("mfr")
        size = estimate(p["package"], p["value"])
        w, h = size if size else (2.5, 2.5)
        if round(rot) % 180 == 90:
            w, h = h, w
        p["box"] = [round(x - w / 2, 3), round(y - h / 2, 3), round(x + w / 2, 3), round(y + h / 2, 3)]
        p["est"] = True
        parts.append(p)
    return parts


LOOSE = re.compile(r"^(Pad|Hole)_gge\d")  # loose pads and holes, which KiCad imports as footprints of their own


def arc_points(s, m, e):
    """points along the arc from s through m to e, so its bulge counts and not just its ends"""
    (x1, y1), (x2, y2), (x3, y3) = s, m, e
    d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2))
    if abs(d) < 1e-9:
        return [s, m, e]
    q1, q2, q3 = x1 * x1 + y1 * y1, x2 * x2 + y2 * y2, x3 * x3 + y3 * y3
    cx = (q1 * (y2 - y3) + q2 * (y3 - y1) + q3 * (y1 - y2)) / d
    cy = (q1 * (x3 - x2) + q2 * (x1 - x3) + q3 * (x2 - x1)) / d
    r, a0 = math.hypot(x1 - cx, y1 - cy), math.atan2(y1 - cy, x1 - cx)
    turn = lambda y, x: (math.atan2(y - cy, x - cx) - a0) % (2 * math.pi)
    am, ae = turn(y2, x2), turn(y3, x3)
    sweep = ae if am <= ae else ae - 2 * math.pi
    return [(cx + r * math.cos(a0 + sweep * i / 24), cy + r * math.sin(a0 + sweep * i / 24)) for i in range(25)]


def drawn_outline(fp, angle):
    """(x0, y0, x1, y1) around a footprint's pads and drawn body, in the footprint's own coordinates"""
    pts = []
    for g in fp[2:]:
        if not isinstance(g, list):
            continue
        xy = lambda k: (float(kid(g, k)[1]), float(kid(g, k)[2]))
        lay = kid(g, "layer")
        if g[0] == "pad" and kid(g, "at") and kid(g, "size"):
            at, sz = kid(g, "at"), kid(g, "size")
            a = math.radians(float(at[3]) - angle) if len(at) > 3 else math.radians(-angle)
            hw, hh = float(sz[1]) / 2, float(sz[2]) / 2
            w, h = abs(hw * math.cos(a)) + abs(hh * math.sin(a)), abs(hw * math.sin(a)) + abs(hh * math.cos(a))
            px, py = float(at[1]), float(at[2])
            pts += [(px - w, py - h), (px + w, py + h)]
        elif g[0].startswith("fp_") and lay and (lay[1].endswith((".SilkS", ".Silkscreen")) or lay[1] == "Dwgs.User"):
            if g[0] == "fp_circle":
                c, e = xy("center"), xy("end"); r = math.dist(c, e)
                pts += [(c[0] - r, c[1] - r), (c[0] + r, c[1] + r)]
            elif g[0] == "fp_arc" and kid(g, "mid"):
                pts += arc_points(xy("start"), xy("mid"), xy("end"))
            elif g[0] in ("fp_line", "fp_rect"):
                pts += [xy("start"), xy("end")]
            elif g[0] == "fp_poly":
                pts += [(float(p[1]), float(p[2])) for p in kids(kid(g, "pts") or [], "xy")]
    if not pts:
        return None
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def from_kicad_pcb(path, origin, imported=False):
    root = parse(read_text(path))
    setup = kid(root, "setup")
    aux = kid(setup, "aux_axis_origin") if setup else None
    ox, oy = (float(aux[1]), float(aux[2])) if (aux and origin == "aux") else (0.0, 0.0)
    parts = []
    for fp in kids(root, "footprint") + kids(root, "module"):
        at = kid(fp, "at")
        X, Y = float(at[1]), float(at[2])
        A = math.radians(float(at[3])) if len(at) > 3 else 0.0
        layer = kid(fp, "layer")
        side = "bottom" if layer and layer[1].startswith("B.") else "top"
        ref = prop(fp, "Reference"); val = prop(fp, "Value")
        for t in kids(fp, "fp_text"):  # KiCad 7 and older
            if t[1] == "reference": ref = t[2]
            if t[1] == "value": val = t[2]
        if not ref or ref.startswith("#") or ref in ("REF**",) or (imported and LOOSE.match(ref)):
            continue
        ca, sa = math.cos(A), math.sin(A)
        def to_board(lx, ly):  # footprint-local -> board (KiCad rotates counter-clockwise on screen)
            return X + lx * ca + ly * sa, Y - lx * sa + ly * ca
        cy, pads = [], []
        for g in fp[2:]:
            if not isinstance(g, list):
                continue
            lay = kid(g, "layer")
            if g[0] in ("fp_line", "fp_rect", "fp_poly", "fp_circle", "fp_arc") and lay and "CrtYd" in lay[1]:
                for key in ("start", "end", "mid", "center"):
                    k = kid(g, key)
                    if k: cy.append(to_board(float(k[1]), float(k[2])))
                for xy in kids(kid(g, "pts") or [], "xy"):
                    cy.append(to_board(float(xy[1]), float(xy[2])))
            if g[0] == "pad":
                pa, sz = kid(g, "at"), kid(g, "size")
                if pa and sz:
                    px, py = float(pa[1]), float(pa[2]); hw, hh = float(sz[1]) / 2, float(sz[2]) / 2
                    pr = math.radians(float(pa[3])) - A if len(pa) > 3 else 0.0
                    for dx, dy in ((-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)):
                        rx, ry = dx * math.cos(pr) + dy * math.sin(pr), -dx * math.sin(pr) + dy * math.cos(pr)
                        pads.append(to_board(px + rx, py + ry))
        pts, corners = cy or pads or [(X - 1, Y - 1), (X + 1, Y + 1)], None
        if imported:
            b = drawn_outline(fp, math.degrees(A))
            if b:
                pts = corners = [to_board(*q) for q in ((b[0], b[1]), (b[2], b[1]), (b[2], b[3]), (b[0], b[3]))]
        xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
        cad = lambda x, y: (round(x - ox, 3), round(-(y - oy), 3))  # board y points down; Gerber/CAD y points up
        x0, y1 = cad(min(xs), min(ys)); x1, y0 = cad(max(xs), max(ys))
        cx, cyy = cad(X, Y)
        part = {"ref": ref, "value": val or "", "package": str(fp[1]).split(":")[-1],
                "x": cx, "y": cyy, "rot": round(math.degrees(A), 1), "side": side, "box": [x0, y0, x1, y1],
                # the footprint's origin can be pin 1 (connectors, headers), so the dot goes in the middle of its outline
                "dot": [round((x0 + x1) / 2, 3), round((y0 + y1) / 2, 3)]}
        if corners and abs(math.degrees(A)) % 90 > 0.5:  # placed at an angle: the turned outline, not the upright box around it
            part["poly"] = [list(cad(*q)) for q in corners]
        mfr = next((prop(fp, f) for f in MFR_FIELDS if prop(fp, f)), None)
        if mfr and mfr.strip() not in ("", "~"):
            part["mfr"] = mfr.strip()
        parts.append(part)
    return parts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("out")
    ap.add_argument("--origin", choices=["aux", "page"], default="aux",
                    help=".kicad_pcb only: measure from the drill/place origin (default) or the page origin")
    ap.add_argument("--imported", action="store_true",
                    help=".kicad_pcb only: it was imported from another tool, so take outlines from the pads and silkscreen")
    a = ap.parse_args()
    parts = from_kicad_pcb(a.input, a.origin, a.imported) if a.input.endswith(".kicad_pcb") else from_csv(a.input)
    parts.sort(key=lambda p: [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", p["ref"])])
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    Path(a.out).write_text(json.dumps(parts, separators=(",", ":")).replace("},{", "},\n{"))
    bottom = sum(p["side"] == "bottom" for p in parts)
    est = sum(1 for p in parts if p.get("est"))
    print(f"{len(parts)} parts ({bottom} on the bottom) written to {a.out}" + (f"; outlines estimated from package names" if est else ""))


if __name__ == "__main__":
    main()
