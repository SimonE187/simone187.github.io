#!/usr/bin/env python3
"""
make_schematic.py - turn a KiCad schematic into a schematic folder for the design viewer.

Usage:
    python3 tools/make_schematic.py path/to/project.kicad_sch design/myproject/schematic

What it does:
  1. Runs kicad-cli twice to export every sheet as SVG, once with the "Portfolio light" colour
     theme and once with "Portfolio dark" (install them from tools/kicad-themes first; see README).
  2. Reads the .kicad_sch files and writes sheets.json:
       - the sheet hierarchy and where each hierarchical sheet symbol sits on its parent sheet
       - dashed or dotted rectangles with a title inside them ("groups", e.g. functional stages)
       - every part: reference, value, part number ("Mfr. No." or --mfr-field), footprint, a dot at the
         centre of its drawn symbol, and a hover area around the symbol and its pins (never drawn)
       - the drawn area of each sheet ("fit"), so the view starts on the drawing, not the empty page
  3. Copies the SVGs in as <sheet-id>.svg and <sheet-id>.dark.svg. Given only light SVGs (--svg-light), it makes
     the dark ones itself by swapping each "Portfolio light" colour for its "Portfolio dark" one.

Options:
    --light THEME / --dark THEME   KiCad colour theme names (default "Portfolio light" / "Portfolio dark")
    --no-dark                      export only the light version
    --kicad-cli PATH               kicad-cli executable if it isn't on your PATH
    --svg-light DIR --svg-dark DIR use SVGs you exported yourself instead of running kicad-cli
                                   (KiCad: File > Plot, SVG, theme "Portfolio light", drawing sheet off,
                                   Plot All Pages). --svg-light alone is enough: the dark set is derived.
    --mfr-field NAME               symbol field with the manufacturer part number (default "Mfr. No." and others)
    --imported                     the parts come from another tool's library: see imported_value()
    --value PART=VALUE             value for every part with this part number (repeat for more)
    --line-scale N                 make lines and text N times thicker than KiCad draws them (default 1)

Tested with KiCad 7 files; KiCad 8-10 files use the same structure.
"""
import argparse, json, math, re, shutil, subprocess, sys, tempfile
from pathlib import Path

PAPER = {"A5": (210, 148), "A4": (297, 210), "A3": (420, 297), "A2": (594, 420), "A1": (841, 594), "A0": (1189, 841),
         "A": (279.4, 215.9), "B": (431.8, 279.4), "C": (558.8, 431.8), "D": (863.6, 558.8), "E": (1117.6, 863.6),
         "USLetter": (279.4, 215.9), "USLegal": (355.6, 215.9), "USLedger": (431.8, 279.4)}


sys.path.insert(0, str(Path(__file__).resolve().parent))
from kicad_sexpr import parse, kids, kid, prop  # noqa: E402


NOT_VALUES = {"reference", "footprint", "datasheet", "description"}


def hidden(p):
    """KiCad 9+ writes (hide yes) on the property; older files put hide inside its (effects ...)."""
    for c in p[3:]:
        if isinstance(c, list) and c and c[0] == "hide" and (len(c) == 1 or c[1] == "yes"):
            return True
        if isinstance(c, list) and c and c[0] == "effects":
            if "hide" in c or any(isinstance(e, list) and e[:2] == ["hide", "yes"] for e in c):
                return True
    return False


PASSIVE = re.compile(r"^(R|C|L|FB)\d")


def shown_value(sym):
    """A part's value. Parts brought in from Altium keep the part number in Value and the value in
    ALTIUM_VALUE; for passives that's the value as Altium wrote it, consistently spaced ("1 µF"), so it wins
    for R, C and L. For other parts it can hold a spec instead (a TVS diode's capacitance), so those take the
    first field drawn next to the symbol other than its reference: Value on a normal KiCad symbol, or
    whichever field the sheet shows instead."""
    alt = (prop(sym, "ALTIUM_VALUE") or "").strip()
    if alt and alt not in ("*", "~") and PASSIVE.match(prop(sym, "Reference") or ""):
        return alt
    for p in kids(sym, "property"):
        if len(p) > 2 and isinstance(p[1], str) and p[1].casefold() not in NOT_VALUES \
                and str(p[2]).strip() not in ("", "~", "*") and not hidden(p):
            return p[2].strip()
    return prop(sym, "Value") or ""


# symbol fields that may hold the manufacturer's part number, first match wins (--mfr-field adds to the front)
MFR_FIELDS = ["Mfr. No.", "MPN", "Manufacturer Part Number", "Manufacturer Part", "Mfr_No", "MFR#", "Part Number", "LCSC"]


RATING = re.compile(r"^(?:FUSE\s+)?(\d+(?:\.\d+)?)\s*([kMGm]?)(Hz|A)$", re.I)
HEADER = re.compile(r"^HDR-\w-[\d.]+_(\d+)x(\d+)$", re.I)


def imported_value(ref, value, mfr):
    """--imported: (value, part number) for a part from another tool's library, where Value is often the library's
    own name for the part ("D_5A", "FERRIT").
      - resistors and capacitors keep their value and get no part number (only a few of them have one)
      - a rating stays the value, written like the others: "20MHz" -> "20 MHz", "FUSE 1A" -> "1 A"
      - other parts show their part number; one without a part number keeps its value ("HDR-M-2.54_1x2" -> "1×2 pin header")"""
    if re.match(r"^[RC]\d", ref):
        return value, None
    m = RATING.match(value)
    if m:
        return f"{m.group(1)} {m.group(2)}{m.group(3)}", mfr
    if mfr:
        return mfr, mfr
    m = HEADER.match(value)
    return (f"{m.group(1)}\u00d7{m.group(2)} pin header" if m else value), None


def num(v):
    return float(v)


# ---------------------------------------------------------------- symbol outlines
def lib_bboxes(root):
    """points of each library symbol, per unit, in KiCad symbol coords (y up): (body graphics, pin lines)"""
    out = {}
    libs = kid(root, "lib_symbols") or []
    for sym in kids(libs, "symbol"):
        name = sym[1]
        is_power = kid(sym, "power") is not None
        per_unit = {}
        for sub in kids(sym, "symbol"):
            m = re.search(r"_(\d+)_(\d+)$", sub[1])
            unit = int(m.group(1)) if m else 0
            pts, pins = [], []   # body graphics, pin lines
            for g in sub[2:]:
                if not isinstance(g, list):
                    continue
                t = g[0]
                if t == "rectangle":
                    s, e = kid(g, "start"), kid(g, "end")
                    pts += [(num(s[1]), num(s[2])), (num(e[1]), num(e[2]))]
                elif t in ("polyline", "bezier"):
                    pts += [(num(p[1]), num(p[2])) for p in kids(kid(g, "pts") or [], "xy")]
                elif t == "circle":
                    c, r = kid(g, "center"), num(kid(g, "radius")[1])
                    pts += [(num(c[1]) - r, num(c[2]) - r), (num(c[1]) + r, num(c[2]) + r)]
                elif t == "arc":
                    for key in ("start", "mid", "end"):
                        k = kid(g, key)
                        if k: pts.append((num(k[1]), num(k[2])))
                elif t == "pin":
                    at, ln = kid(g, "at"), kid(g, "length")
                    x, y, a = num(at[1]), num(at[2]), num(at[3]) if len(at) > 3 else 0
                    L = num(ln[1]) if ln else 0
                    pins += [(x, y), (x + L * math.cos(math.radians(a)), y + L * math.sin(math.radians(a)))]
            u = per_unit.setdefault(unit, ([], []))
            u[0].extend(pts); u[1].extend(pins)
        out[name] = (per_unit, is_power)
    return out


def place(pts, at, mirror):
    """symbol coords (y up) -> sheet coords (mm, y down)"""
    x0, y0 = num(at[1]), num(at[2])
    a = math.radians(num(at[3]) if len(at) > 3 else 0)
    ca, sa = round(math.cos(a), 6), round(math.sin(a), 6)
    res = []
    for x, y in pts:
        y = -y                       # flip to screen y-down
        rx, ry = x * ca + y * sa, -x * sa + y * ca
        if mirror == "x": ry = -ry
        if mirror == "y": rx = -rx
        res.append((x0 + rx, y0 + ry))
    return res


def bbox(pts, pad=0.0):
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    return [min(xs) - pad, min(ys) - pad, max(xs) + pad, max(ys) + pad]


def r2(v):
    return round(v, 2)


# ---------------------------------------------------------------- one sheet file
class Sheet:
    pad = 1.27                      # hover margin around a symbol, mm (the area is never drawn)
    mfr_fields = MFR_FIELDS
    imported = False
    values = {}                     # part number -> value, for parts whose symbol doesn't have one (--value)

    def __init__(self, path_file):
        self.file = Path(path_file)
        self.root = parse(self.file.read_text(encoding="utf-8"))
        self.libs = lib_bboxes(self.root)

    def page(self):
        p = kid(self.root, "paper")
        if not p:
            return [297, 210]
        if p[1] == "User":
            w, h = num(p[2]), num(p[3])
        else:
            w, h = PAPER.get(p[1], (297, 210))
        if "portrait" in p:
            w, h = h, w
        return [w, h]

    def children(self):
        out = []
        for s in kids(self.root, "sheet"):
            at, size = kid(s, "at"), kid(s, "size")
            name = prop(s, "Sheetname") or prop(s, "Sheet name") or "sheet"
            file = prop(s, "Sheetfile") or prop(s, "Sheet file")
            uid = kid(s, "uuid")
            out.append({"name": name, "file": file, "uuid": uid[1] if uid else name,
                        "rect": [r2(num(at[1])), r2(num(at[2])), r2(num(size[1])), r2(num(size[2]))]})
        return out

    def groups(self):
        texts = []
        for t in kids(self.root, "text"):
            at = kid(t, "at")
            texts.append((t[1], num(at[1]), num(at[2])))
        out = []
        for r in kids(self.root, "rectangle"):
            stroke = kid(r, "stroke"); typ = kid(stroke, "type") if stroke else None
            if not typ or typ[1] not in ("dash", "dot", "dash_dot", "dash_dot_dot"):
                continue
            s, e = kid(r, "start"), kid(r, "end")
            x0, y0, x1, y1 = min(num(s[1]), num(e[1])), min(num(s[2]), num(e[2])), max(num(s[1]), num(e[1])), max(num(s[2]), num(e[2]))
            inside = [t for t in texts if x0 <= t[1] <= x1 and y0 <= t[2] <= y0 + 10]
            if not inside:
                continue
            inside.sort(key=lambda t: (t[2], t[1]))
            title = inside[0][0].replace("\\n", " ").strip()
            out.append({"title": title,  # as written on the sheet (lower-casing would mangle SWD, I2C, ADC)
                        "rect": [r2(x0), r2(y0), r2(x1 - x0), r2(y1 - y0)]})
        return out

    def parts(self, inst_path):
        out = []
        for s in kids(self.root, "symbol"):
            lib_id = kid(s, "lib_id")
            if not lib_id:
                continue
            unit = int(kid(s, "unit")[1]) if kid(s, "unit") else 1
            ref = None
            inst = kid(s, "instances")
            if inst:
                for proj in kids(inst, "project"):
                    for p in kids(proj, "path"):
                        if p[1] == inst_path and kid(p, "reference"):
                            ref = kid(p, "reference")[1]
            if ref is None:  # KiCad 6 keeps instances in the root file; fall back to the property
                ref = prop(s, "Reference")
            if not ref or ref.startswith("#"):
                continue
            per_unit, is_power = self.libs.get(lib_id[1], ({}, False))
            if is_power:
                continue
            common, own = per_unit.get(0, ([], [])), per_unit.get(unit, ([], []))
            body, pins = common[0] + own[0], common[1] + own[1]
            if not body and not pins:
                continue
            mir = kid(s, "mirror")
            at, m = kid(s, "at"), (mir[1] if mir else None)
            core = place(body or pins, at, m)          # the drawn symbol (pins only if it has no drawing)
            c = bbox(core)
            a = bbox(core + place(pins, at, m), self.pad)  # hover area: symbol and pins, plus a margin
            value = shown_value(s)
            p = {"ref": ref, "value": value, "footprint": prop(s, "Footprint") or "",
                 "dot": [r2((c[0] + c[2]) / 2), r2((c[1] + c[3]) / 2)],
                 "rect": [r2(a[0]), r2(a[1]), r2(a[2] - a[0]), r2(a[3] - a[1])]}
            mfr = (next((prop(s, f) for f in self.mfr_fields if prop(s, f)), None) or "").strip()
            mfr = "" if mfr == "~" else mfr
            if self.imported:
                p["value"], mfr = imported_value(ref, value, mfr)
            if mfr:
                p["mfr"] = mfr
                p["value"] = self.values.get(mfr, p["value"])
            dnp = kid(s, "dnp")
            if dnp and len(dnp) > 1 and dnp[1] == "yes":
                p["dnp"] = True
            out.append(p)
        return out

    def extent(self, parts, children, groups):
        pts = []
        for p in parts + children + groups:
            x, y, w, h = p["rect"]; pts += [(x, y), (x + w, y + h)]
        for w in kids(self.root, "wire") + kids(self.root, "bus") + kids(self.root, "polyline"):
            pts += [(num(p[1]), num(p[2])) for p in kids(kid(w, "pts") or [], "xy")]
        for t in kids(self.root, "label") + kids(self.root, "global_label") + kids(self.root, "hierarchical_label") + kids(self.root, "text"):
            at = kid(t, "at")
            if at:
                x, y = num(at[1]), num(at[2]); pts += [(x - 3, y - 3), (x + 3 + 1.3 * len(str(t[1])) * 0.8, y + 3)]
        if not pts:
            return None
        b = bbox(pts, 6)
        return [r2(b[0]), r2(b[1]), r2(b[2] - b[0]), r2(b[3] - b[1])]


# ---------------------------------------------------------------- whole project
def slug(s):
    return re.sub(r"[^a-z0-9]+", "_", s.lower()).strip("_") or "sheet"


def export_svgs(cli, root, theme, dest):
    dest.mkdir(parents=True, exist_ok=True)
    cmd = [cli, "sch", "export", "svg", "--exclude-drawing-sheet", "--no-background-color", "-o", str(dest)]
    if theme:
        cmd += ["--theme", theme]
    print("Running:", " ".join(cmd + [str(root)]))
    r = subprocess.run(cmd + [str(root)], capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"kicad-cli failed:\n{r.stdout}\n{r.stderr}")
    # kicad-cli silently falls back to KiCad's default colours if the theme isn't installed
    sample = "".join(f.read_text(errors="ignore")[:200000] for f in list(dest.glob("*.svg"))[:3]).upper()
    if theme and ("#840000" in sample or "#006464" in sample):
        print(f"  ! The SVGs use KiCad's default colours, so the theme '{theme}' wasn't found.\n"
              f"    Copy tools/kicad-themes/*.json into KiCad's colors folder (see BUILDING.md) and run again.")


def theme_map(light="portfolio-light.json", dark="portfolio-dark.json"):
    """each colour of the light theme -> the dark theme's colour for the same item"""
    folder = Path(__file__).resolve().parent / "kicad-themes"
    L = json.loads((folder / light).read_text())["schematic"]
    D = json.loads((folder / dark).read_text())["schematic"]
    hx = lambda v: (lambda m: "#%02x%02x%02x" % tuple(int(x) for x in m.groups()) if m else None)(
        re.match(r"rgba?\((\d+),\s*(\d+),\s*(\d+)", v or ""))
    out = {}
    for k, v in L.items():
        a, b = hx(v), hx(D.get(k))
        if a and b:
            out.setdefault(a, b)
    return out


TOKEN = re.compile(r'(<g\b[^>]*>)|(</g>)|((?:<path d="[^"]*"\s*/>\s*){2,})', re.S)


def slim_svg(text):
    """Make a KiCad SVG lighter for the browser without changing how it looks: KiCad writes every line segment of
    its stroke-font text as its own <path>, tens of thousands per sheet. Runs of plain paths inside an unfilled
    group are merged into one path (filled groups are left alone, as merging could change how they fill), and
    coordinates are rounded to 0.001 mm."""
    # each text item is a <g class="stroked-text"> holding only its strokes: unwrap it so neighbouring text merges too
    text = re.sub(r'<g class="stroked-text">\s*<desc>[^<]*</desc>\s*((?:<path d="[^"]*"\s*/>\s*)*)</g>', r"\1", text)
    out, styles, pos = [], [], 0
    for m in TOKEN.finditer(text):
        out.append(text[pos:m.start()]); pos = m.end()
        if m.group(1):
            st = re.search(r'style="([^"]*)"', m.group(1))
            styles.append(st.group(1) if st else None)
            out.append(m.group(1))
        elif m.group(2):
            if styles:
                styles.pop()
            out.append(m.group(2))
        else:
            style = next((x for x in reversed(styles) if x), "")
            if re.search(r"fill\s*:\s*none", style):
                ds = re.findall(r'<path d="([^"]*)"', m.group(3))
                out.append('<path d="' + " ".join(" ".join(d.split()) for d in ds) + '"/>\n')
            else:
                out.append(m.group(3))
    out.append(text[pos:])
    text = "".join(out)
    rnd = lambda m: ("%.3f" % float(m.group())).rstrip("0").rstrip(".")
    return re.sub(r"<[^>]+>", lambda t: re.sub(r"-?\d+\.\d{4,}", rnd, t.group()), text)


def tune_svg(src, dest, line_scale, recolour=None, slim=True):
    """copy a sheet SVG: slimmed (see slim_svg), optionally with scaled line widths and swapped colours (light -> dark)"""
    text = Path(src).read_text(encoding="utf-8")
    if slim:
        text = slim_svg(text)
    if recolour:
        text = re.sub(r"#[0-9a-fA-F]{6}", lambda m: recolour.get(m.group().lower(), m.group()), text)
    if line_scale and abs(line_scale - 1) > 1e-6:
        scale = lambda m: f"{m.group(1)}{float(m.group(2)) * line_scale:.4f}"
        text = re.sub(r'(stroke-width\s*[:=]\s*"?)([0-9]*\.?[0-9]+)', scale, text)
    Path(dest).write_text(text, encoding="utf-8")


def find_svg(folder, root_stem, chain):
    """kicad-cli names files <root>.svg for the root and <root>-<Sheet>-<SubSheet>.svg below it"""
    if not chain:
        cand = folder / f"{root_stem}.svg"
        return cand if cand.exists() else None
    for name in ("-".join([root_stem] + chain), "-".join([root_stem, chain[-1]])):
        for f in folder.glob("*.svg"):
            if f.stem == name or f.stem.replace(" ", "_") == name.replace(" ", "_"):
                return f
    ends = [f for f in folder.glob("*.svg") if f.stem.endswith("-" + chain[-1])]
    return ends[0] if len(ends) == 1 else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("out")
    ap.add_argument("--light", default="Portfolio light")
    ap.add_argument("--dark", default="Portfolio dark")
    ap.add_argument("--no-dark", action="store_true")
    ap.add_argument("--kicad-cli", default="kicad-cli")
    ap.add_argument("--svg-light")
    ap.add_argument("--svg-dark")
    ap.add_argument("--value", action="append", default=[], metavar="PART=VALUE",
                    help='value for every part with this part number, e.g. "74479775233=3.3 \u00b5H"')
    ap.add_argument("--imported", action="store_true",
                    help="parts come from another tool's library: show part numbers instead of library names")
    ap.add_argument("--line-scale", type=float, default=1.0,
                    help="multiply line and text stroke widths in the SVGs (default 1: KiCad's widths)")
    ap.add_argument("--mfr-field", action="append", default=[],
                    help='symbol field holding the part number (default: tries "Mfr. No.", "MPN", ...)')
    a = ap.parse_args()
    Sheet.mfr_fields = a.mfr_field + MFR_FIELDS
    Sheet.imported = a.imported
    Sheet.values = dict(v.split("=", 1) for v in a.value)

    root = Path(a.root).resolve()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp())
    light = Path(a.svg_light) if a.svg_light else work / "light"
    dark = Path(a.svg_dark) if a.svg_dark else (None if a.no_dark or a.svg_light else work / "dark")
    derive_dark = theme_map() if (a.svg_light and not a.svg_dark and not a.no_dark) else None
    if not a.svg_light:
        if not shutil.which(a.kicad_cli):
            sys.exit("kicad-cli not found. Install KiCad, or pass --kicad-cli /path/to/kicad-cli.")
        export_svgs(a.kicad_cli, root, a.light, light)
        if dark and not a.svg_dark:
            export_svgs(a.kicad_cli, root, a.dark, dark)

    cache, sheets, used_ids = {}, [], set()

    def load(path):
        if path not in cache:
            cache[path] = Sheet(path)
        return cache[path]

    root_uuid = kid(load(root).root, "uuid")[1]

    def walk(path, inst_path, chain, title, parent_id):
        sh = load(path)
        sid = slug(chain[-1]) if chain else slug(root.stem)
        base, i = sid, 2
        while sid in used_ids:
            sid = f"{base}_{i}"; i += 1
        used_ids.add(sid)
        children = sh.children()
        parts = sh.parts(inst_path)
        groups = sh.groups()
        entry = {"id": sid, "title": title, "page_mm": sh.page(), "parent": parent_id,
                 "fit": sh.extent(parts, children, groups), "children": [], "groups": groups, "parts": parts}
        src = find_svg(light, root.stem, chain)
        if src:
            tune_svg(src, out / f"{sid}.svg", a.line_scale); entry["file"] = f"{sid}.svg"
        else:
            print(f"  ! no SVG found for sheet {'/'.join(chain) or 'root'}")
        if dark:
            d = find_svg(dark, root.stem, chain)
            if d:
                tune_svg(d, out / f"{sid}.dark.svg", a.line_scale); entry["file_dark"] = f"{sid}.dark.svg"
        elif derive_dark and src:
            tune_svg(src, out / f"{sid}.dark.svg", a.line_scale, derive_dark); entry["file_dark"] = f"{sid}.dark.svg"
        sheets.append(entry)
        for c in children:
            child_path = path.parent / c["file"]
            if not child_path.exists():
                print(f"  ! missing sheet file {child_path}")
                continue
            cid = walk(child_path, inst_path + "/" + c["uuid"], chain + [c["name"]], c["name"].replace("_", " "), sid)
            entry["children"].append({"id": cid, "name": c["name"], "rect": c["rect"]})
        print(f"  {sid:24s} {len(parts):3d} parts, {len(entry['children'])} sheet symbols, {len(groups)} groups")
        return sid

    root_id = walk(root, "/" + root_uuid, [], "Top level", None)  # every project's top sheet is called "Top level", whatever its title block says
    # root instance path is "/<root uuid>" in KiCad 7+; children are "/<root uuid>/<sheet uuid>/..."
    for s in sheets:
        if s["parent"] is None:
            del s["parent"]
    data = {"root": root_id, "sheets": sheets}
    (out / "sheets.json").write_text(json.dumps(data, indent=1, ensure_ascii=False))
    total = sum(len(s["parts"]) for s in sheets)
    print(f"Done: {len(sheets)} sheets, {total} parts written to {out}")
    shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
