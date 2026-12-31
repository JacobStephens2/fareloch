"""Turn parse results into label readings with a confidence.

usage: make-readings.py OUT.jsonl EXCLUDE.txt PARSED.jsonl... [--eyes EYES.jsonl]...
Output, one JSON object a line, best guess per product:
{"code","sv","su","sl","serving":[kcal,c,p,f,fibre,sugar],"per100":null|[...],"by","conf"}
Numbers read by eye replace OCR ones. "per100" is filled only from labels that print per 100 g/ml: there "sv" is 100, "serving" repeats
the per-100 numbers, and "portion" is the portion size the label mentions, if any.
"""
import json, os, sys

SURE, LIKELY, WEAK = .97, .9, .7


def confidence(q):
    """How far one image's reading can be trusted, from the checks it passed."""
    v = q["values"]
    if q["panels"] >= 2 and q["rivals"] >= 2 and not q["fr"] and not q["dual"]:
        return .6
    tight = q["gap"] <= .03 * max(q["hi"], v[0])
    loose = q["gap"] <= max(8, .12 * max(q["hi"], v[0]))
    if not loose or max(v[:4]) > 1600:
        return 0
    if q["sv"] and q["su"] == "g" and (v[1] + v[2] + v[3] > q["sv"] * 1.05 + 1.5 or v[0] > 9.05 * q["sv"] + 5):
        return .2
    if q["foreign"] and not q["us"]:
        return .4
    score = 0
    score += 2 if tight else 0
    score += min(q["dvgood"], 3) - 1.5 * q["dvbad"]
    score += 1 if q["both"] >= 3 else 0
    score += 1 if q["minw"] >= .9 else (0 if q["minw"] >= .6 else -1.5)
    score += 1 if q["margin"] >= 1.5 else (0 if q["margin"] >= .6 else -1.5)
    if v[0] == 0 and max(v[1:4]) == 0:
        score -= .5
    if score >= 5:
        return SURE
    if score >= 3:
        return LIKELY
    return WEAK if score >= 1.5 else .4


def same(a, b):
    return all(x is None or y is None or abs(x - y) <= max(.51, .03 * abs(x)) for x, y in zip(a["values"][:4], b["values"][:4]))


def confidence100(q):
    return {5: .95, 4: .9, 3: .75}.get(q["quality"], .6)


def choose100(images):
    good = sorted(((confidence100(q), int(n) if n.isdigit() else 0, q) for n, q in images if "per100" in q), key=lambda g: g[:2])
    if not good:
        return None
    conf, n, q = good[-1]
    if any(abs(g[2]["per100"][0] - q["per100"][0]) > .05 * max(q["per100"][0], 20) for g in good if g[0] >= .9):
        conf = min(conf, .75)
    return {"sv": 100, "su": q["su"], "sl": None, "serving": q["per100"], "per100": q["per100"], "portion": q["sv"], "by": "ocr", "conf": conf, "img": n}


def choose(images):
    good = [(confidence(q), int(n) if n.isdigit() else 0, q) for n, q in images if "values" in q]
    good = [g for g in good if g[0] > 0]
    if not good:
        return None
    top = max(g[0] for g in good)
    pool = [g for g in good if g[0] >= top - .001]
    conf, n, best = max(pool, key=lambda g: (g[2]["sv"] is not None, g[1]))
    agree = sum(same(best, g[2]) for g in good if g[2] is not best)
    clash = sum(not same(best, g[2]) for g in good if g[2] is not best and g[0] >= LIKELY)
    if agree and not clash:
        conf = min(.98, conf + (.01 if conf >= SURE else .04))
    if clash:
        conf = min(conf, .75)
    # the household measure and weight may be clearer on another photo of the same panel
    serve = [g[2] for g in good if same(best, g[2]) and g[2]["sv"]]
    serve.sort(key=lambda q: -q["svw"])
    votes = {}
    for q in serve:
        votes[(q["sv"], q["su"])] = votes.get((q["sv"], q["su"]), 0) + q["svw"]
    sv = su = sl = None
    if votes:
        sv, su = max(votes, key=votes.get)
        sl = next((q["sl"] for q in serve if q["sv"] == sv and q["sl"]), None)
    # keep every photo's fibre and sugar if the best one lost them
    v = list(best["values"])
    for g in good:
        if same(best, g[2]):
            for i in (4, 5):
                if v[i] is None:
                    v[i] = g[2]["values"][i]
    if sv is not None and not (0 < sv <= 1000):
        sv = su = None
    if sv and su == "g" and v[1] + v[2] + v[3] > sv * 1.05 + 1.5:
        sv = su = None
    return {"sv": sv, "su": su, "sl": sl, "serving": v, "per100": None, "by": "ocr", "conf": round(conf, 2), "img": n}


if __name__ == "__main__":
    out, exclude, *rest = sys.argv[1:]
    skip = {line.strip().lstrip("0") for line in open(exclude) if line.strip()}
    readings, eyes = {}, False
    for name in rest:
        if name == "--eyes":
            eyes = True
            continue
        for line in open(name):
            o = json.loads(line)
            if o["code"].lstrip("0") in skip:
                continue
            if eyes:
                readings[o["code"]] = o
            elif o["code"] not in readings:
                r = choose(o["images"])
                if not r or r["conf"] < .9:
                    other = choose100(o["images"])
                    if other and (not r or other["conf"] > r["conf"]):
                        r = other
                if r and r["conf"] >= .7:
                    readings[o["code"]] = {"code": o["code"], **r}
    with open(out + ".tmp", "w") as f:
        for r in readings.values():
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    os.replace(out + ".tmp", out)
    print(len(readings), "readings")
