"""Turn the second look (run-more.py) into label readings, and give weights to readings that lack one.

usage: make-more.py OUT.jsonl EXCLUDE.txt MORE.jsonl... [--have READINGS.jsonl]... [--weigh READINGS.jsonl]...
Output lines are like make-readings.py's, with "rule" (how it was read) and, where used, "zero" (nutrients a Supplement Facts panel
leaves out, which US rules allow only when they round to zero) and "svFrom": "net" (the serving is the whole package, its weight
is the net contents printed on the pack). Barcodes with a reading in --have are only weighed, and only if their reading has no weight.
"""
import json, os, sys

CONF = {"moved": .93, "calories apart": .91, "per100": .92, "supplement": .91, "supplement, nothing listed": .9}


def same(a, b):
    return all(abs(x - y) <= max(.51, .03 * abs(x)) for x, y in zip(a[:4], b[:4]))


def plausible(v, sv, su):
    """The weight can hold the numbers: no more macros than grams, no more energy than fat."""
    return 5 <= sv <= 1000 and v[1] + v[2] + v[3] <= sv * 1.05 + 1 and v[0] <= 9.02 * sv + 5


def package_weight(o):
    """(amount, unit, word) when the label's serving is the whole package and the pack prints one net content."""
    words = {w for _, w in o.get("whole", [])}
    nets = {(round(a, 1), u) for _, a, u in o.get("net", [])}
    if not words or not nets or len({u for _, u in nets}) > 1:
        return None
    # a box of twelve prints both the can and the whole box: the others must be exact multiples of the smallest
    low = min(nets)[0]
    if any(a > low * 1.03 and (round(a / low) < 2 or abs(a / low - round(a / low)) > .03) for a, _ in nets):
        return None
    return (*min(nets), sorted(words)[0])


def choose(o):
    """One reading for the product: rules in order of trust, and none if two photos disagree."""
    found = [(CONF[r["rule"]], int(n) if n.isdigit() else 0, n, r) for n, r in o["images"] if r["rule"] in CONF]
    if not found:
        return None
    for per100 in (False, True):
        pool = [f for f in found if f[3]["per100"] == per100]
        if not pool:
            continue
        pool.sort(key=lambda f: (f[3]["sv"] is not None, f[0], f[1]))
        conf, _, n, r = pool[-1]
        if any(not same(r["values"], f[3]["values"]) for f in pool):
            return None
        conf = min(.97, conf + .03 * (len(pool) > 1))
        v = r["values"]
        sv, su = r["sv"], r["su"]
        if sv and not per100 and not plausible(v, max(sv, 5), su):
            sv = su = None
        out = {"code": o["code"], "sv": sv, "su": su, "sl": r["sl"], "serving": v, "per100": v if per100 else None,
               "by": "ocr", "conf": round(conf, 2), "img": n, "rule": r["rule"]}
        if r["zero"]:
            out["zero"] = r["zero"]
        return out
    return None


def weigh(r, o):
    """The reading with the net contents as its serving weight, if they fit."""
    w = package_weight(o)
    if not w or r["sv"] or not plausible(r["serving"], w[0], w[1]):
        return None
    if w[1] == "ml" and (r["serving"][0] > 1.3 * w[0] or isinstance(w[0], int) and w[2] not in ("can", "bottle", "carton")):
        return None  # the drink in a boxed meal
    return {**r, "sv": w[0], "su": w[1], "sl": r["sl"] or f"1 {w[2]}", "svFrom": "net"}


if __name__ == "__main__":
    out, exclude, *rest = sys.argv[1:]
    skip = {line.strip().lstrip("0") for line in open(exclude) if line.strip()}
    have, weightless, more, kind = set(), {}, {}, None
    for name in rest:
        if name in ("--have", "--weigh"):
            kind = name
            continue
        for line in open(name):
            o = json.loads(line)
            if o["code"].lstrip("0") in skip:
                continue
            if kind is None:
                more.setdefault(o["code"], o)
            elif o["conf"] >= .9 and None not in o["serving"][:4]:
                if kind == "--have":
                    have.add(o["code"])
                elif not o["sv"]:
                    weightless[o["code"]] = o
    lines = []
    for code, o in more.items():
        r = None if code in have else choose(o)
        if r:
            lines.append(weigh(r, o) or r)
        elif code in weightless:
            r = weigh(weightless[code], o)
            if r:
                lines.append(r)
    with open(out + ".tmp", "w") as f:
        for r in lines:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    os.replace(out + ".tmp", out)
    print(len(lines), "readings,", sum("svFrom" in r for r in lines), "weighed by the net contents")
