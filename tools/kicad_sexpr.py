"""Small reader for KiCad's s-expression files (.kicad_sch, .kicad_pcb), shared by the tools."""
import re


# KiCad 9+ can embed datasheets, fonts and 3D models in a file as long base64 blocks: (data |....|).
# Nothing here needs them, and dropping them first keeps a file with embedded datasheets fast to read.
EMBEDDED_DATA = re.compile(r"\(data \|[^|]*\|\s*\)")


def parse(text):
    text = EMBEDDED_DATA.sub("(data)", text)
    tokens = re.findall(r'"(?:[^"\\]|\\.)*"|\(|\)|[^\s()"]+', text)
    stack, cur = [], []
    for t in tokens:
        if t == "(":
            stack.append(cur); cur = []
        elif t == ")":
            done = cur; cur = stack.pop(); cur.append(done)
        elif t.startswith('"'):
            cur.append(re.sub(r'\\(.)', lambda m: {"n": "\n", "t": "\t"}.get(m.group(1), m.group(1)), t[1:-1]))
        else:
            cur.append(t)
    return cur[0]


def kids(node, name):
    return [c for c in node if isinstance(c, list) and c and c[0] == name]


def kid(node, name):
    k = kids(node, name)
    return k[0] if k else None


def prop(node, key):
    for p in kids(node, "property"):
        if len(p) > 2 and p[1] == key:
            return p[2]
    return None
