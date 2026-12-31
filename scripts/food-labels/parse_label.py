"""Read a US (or Canadian) Nutrition Facts panel out of Google Vision OCR.

parse_response(response) -> dict or None, where response is one item of the
OCR file's "responses" list. Values are per serving, as printed on the label.

Two readings are combined: one follows each printed row by the position of its
words, one follows the OCR's own text order. Every value found becomes a
candidate; the set that best satisfies the label's own arithmetic wins
(calories = 4C + 4P + 9F, and the % Daily Value printed beside each amount).
"""
import math, re

import numpy as np

ORDER = ("kcal", "c", "p", "f", "fib", "sug")
NUM = r"(?:\d{1,4}(?:[.,]\d{1,2})?|[.,]\d{1,2}|[OoQ](?=\s?g\b|[^a-zA-Z]|$)|[CUDG](?=g\b)|[Il](?=\s?g\b))"
AMOUNT = re.compile(
    r"(?P<lt><|less\s+than|under|moins\s+de)?\s*(?<![\d.,])(?P<n>" + NUM + r")\s?(?P<u>mg|mcg|g(?:rams?|r)?(?![a-z])|[qG]\b|%|kcal|kj|m\b)?", re.I)
# what each row starts with; the text is lower-cased first
KEY = re.compile(
    r"(?P<sat>(?:sat(?:urated|urates|\.)?|trans|poly\s?unsat\w*|mono\s?unsat\w*|saturés|sat fat)\W{0,3}(?:fat|gras)?)"
    r"|(?P<calfat>(?:calories|cal\.?|kcal)\s*(?:from|fr\.?)\s*(?:sat\w*\.?\s*)?fat|fat\s+cal(?:ories|s|\.)?)"
    r"|(?P<pol>sugar\s+alcohols?|polyols?|erythritol|xylitol|sorbitol|maltitol|allulose)"
    r"|(?P<added>(?:incl\w*\.?\s*)?(?:[<\d.,og]+\s*(?:g|9)?\s*)?(?:of\s+)?added\s+sugars?|incl(?:udes|\.)?\b)"
    r"|(?P<sod>sodium|cholest\w*|potassium|calcium|vitamin|iron\b|thiamin\w*|niacin|riboflavin|phosphorus|magnesium|zinc)"
    r"|(?P<f>(?:t[o0]ta\w?\s*)?\bfa[tl]\b(?:\s*/\s*lipides)?|total\s*fa[tl]|total\s+lipid\w*|lipides)"
    r"|(?P<c>(?:t[o0]ta\w?\s*)?carb(?:[o0]hydr\w+|s\b|\.|\b)|total\s*carb\w*|\bcarbo\w*)"
    r"|(?P<fib>(?:diet\w*\.?\s*)?\bfib(?:er|re|ers|res)?\b\.?|dietary\s*fib\w*)"
    r"|(?P<sug>(?:t[o0]ta\w?\s*)?sugars?\b)"
    r"|(?P<p>(?:total\s+)?protein(?:s|es)?\b|\bprot\.)"
    r"|(?P<kcal>\bca[l1][o0]r[il1]es\b|\bcalories?\b)")
NOT_LABEL = {
    "p": re.compile(r"(?:whey|soy|milk|pea|plant|wheat|rice|isolated?|hydroly[sz]ed|vegetable|egg|high|calories)\s*$"),
    "f": re.compile(r"(?:low|non|reduced|less|milk|butter|cream|no|from|cocoa|full|animal|vegetable|trans|sat\w*\.?|unsat\w*)[\s-]*$"),
    "sug": re.compile(r"(?:cane|brown|added|no|low|invert|of|beet|coconut|less|corn|milk|date|raw|organic)\s*$"),
    "c": re.compile(r"(?:low|net|less)[\s-]*$"),
    "fib": re.compile(r"(?:oat|soluble|high|root|insoluble|corn|pea|of|citrus|vegetable)\s*$"),
}
DAILY = {"f": (78, 65, 75), "c": (275, 300), "fib": (28, 25), "p": (50,)}
FOOTNOTE = re.compile(
    r"less\s+than\s+(?:65|80|20|25|300|2[,.]?[34]00)\s*m?g|\b(?:65|80)\s*g\s+(?:80|65)\s*g|300\s*g\s+375\s*g|25\s*g\s+30\s*g|carbohydrates?\s*[:.]?\s*4\W+prot\w*\s*4|fat\s*[:.]?\s*9\b\W+carb|per\s+gram", re.I)


def fnum(text):
    text = text.replace(",", ".")
    if text in "OoQqCcUuDdGg":
        return 0.0
    if text in "IilL":
        return 1.0
    return float(text)


def amounts(text, first_only=True):
    """Gram amounts at the start of a row remainder: [(value, weight, dv, less_than)]."""
    out = []
    pos = 0
    for m in AMOUNT.finditer(text):
        gap = text[pos:m.start()]
        if len(re.sub(r"[^a-z]", "", gap.lower())) > 22:
            break
        unit = (m["u"] or "").lower()
        if unit in ("%", "mcg", "kcal", "kj"):
            if out:
                break
            continue
        if unit in ("mg", "m"):
            if out:
                break
            if m["n"] in "0OoQq":
                out.append((0.0, .5, None, False))
                break
            continue
        value = fnum(m["n"])
        dv = re.match(r"\W{0,6}(?:[<]\s*)?(\d{1,3})\s*%", text[m.end():])
        dv = int(dv[1]) if dv else None
        lt = bool(m["lt"])
        raw = m["n"]
        if unit:
            out.append((value, 1.0, dv, lt))
        elif raw in "OoQq":
            out.append((0.0, .8, dv, lt))
        elif re.fullmatch(r"\d+(?:[.,]\d)?9", raw):
            out.append((fnum(raw[:-1]), .8, dv, lt))
            out.append((value, .1, dv, lt))
        elif re.fullmatch(r"\d+(?:[.,]\d)?[086]", raw) and len(raw) > 1:
            out.append((value, .3, dv, lt))
            out.append((fnum(raw[:-1].rstrip(".,")), .2, dv, lt))
        else:
            out.append((value, .35, dv, lt))
        if first_only:
            break
        pos = m.end()
    return out


class Words:
    """The OCR words, turned upright, with a link from each to the next on its row."""

    def __init__(self, response):
        items = []
        for a in response.get("textAnnotations", [])[1:]:
            v = a["boundingPoly"]["vertices"]
            if len(v) != 4:
                continue
            p = [(q.get("x", 0), q.get("y", 0)) for q in v]
            items.append((a["description"], p))
        self.ok = len(items) >= 12
        if not self.ok:
            return
        sx = sy = 0
        for text, p in items:
            if len(text) >= 3:
                sx += (p[1][0] - p[0][0]) + (p[2][0] - p[3][0])
                sy += (p[1][1] - p[0][1]) + (p[2][1] - p[3][1])
        if not (sx or sy):
            sx = 1
        t = -math.atan2(sy, sx)
        ct, st = math.cos(t), math.sin(t)
        self.w = []
        for text, p in items:
            r = [(x * ct - y * st, x * st + y * ct) for x, y in p]
            left = ((r[0][0] + r[3][0]) / 2, (r[0][1] + r[3][1]) / 2)
            right = ((r[1][0] + r[2][0]) / 2, (r[1][1] + r[2][1]) / 2)
            h = (math.dist(r[0], r[3]) + math.dist(r[1], r[2])) / 2
            dx = right[0] - left[0]
            slope = (right[1] - left[1]) / dx if dx > 2 * h else None
            if slope is not None and abs(slope) > .5:
                slope = None
            self.w.append((text, left, right, max(h, 1), slope))

    def rows(self):
        """Rows of text, each starting at a word nothing else leads to."""
        n = len(self.w)
        lx, ly = (np.array([w[1][k] for w in self.w]) for k in (0, 1))
        rx, ry = (np.array([w[2][k] for w in self.w]) for k in (0, 1))
        h = np.array([w[3] for w in self.w])
        # short words give a poor angle: borrow it from longer words near them
        known = np.array([w[4] is not None for w in self.w])
        slope = np.array([w[4] or 0 for w in self.w])
        if known.any():
            near = np.abs(ly[:, None] - ly[None, :]) + .15 * np.abs(lx[:, None] - lx[None, :])
            pull = np.exp(-near / (3 * np.median(h))) * known[None, :]
            slope = (pull @ slope + 1e-9) / (pull.sum(1) + 1e-6)
        gap = lx[None, :] - rx[:, None]
        off = np.abs(ly[None, :] - (ry[:, None] + slope[:, None] * gap))
        small, large = np.minimum(h[:, None], h[None, :]), np.maximum(h[:, None], h[None, :])
        cost = np.maximum(gap, 0) + 2 * off
        cost[(gap < -.5 * h[:, None]) | (gap > 45 * h[:, None]) | (off >= .5 * np.maximum(small, .55 * large)) | np.eye(n, dtype=bool)] = np.inf
        best = cost.argmin(1)
        order = [int(i) for i in np.argsort(lx)]
        nxt, taken = {}, {}
        for i in order:
            j = int(best[i])
            if cost[i, j] == np.inf:
                continue
            d = gap[i, j]
            if j not in taken or d < taken[j][1]:
                if j in taken:
                    nxt.pop(taken[j][0], None)
                taken[j] = (i, d)
                nxt[i] = j
        out = []
        for i in order:
            if i in taken:
                continue
            row, seen = [], set()
            j = i
            while j is not None and j not in seen:
                seen.add(j)
                row.append(j)
                j = nxt.get(j)
            out.append((self.w[i][1][1], " ".join(self.w[k][0] for k in row)))
        out.sort()
        return [t for _, t in out]


def scan(lines, weight, cand, extra):
    """Collect candidates from lines of text into cand[nutrient]."""
    for n, line in enumerate(lines):
        low = line.lower()
        if FOOTNOTE.search(low):
            continue
        keys = list(KEY.finditer(low))
        for k, m in enumerate(keys):
            kind = m.lastgroup
            if kind in ("sat", "added", "sod"):
                continue
            before = low[:m.start()]
            if kind in NOT_LABEL and NOT_LABEL[kind].search(before) and not m.group().startswith("t"):
                continue
            end = keys[k + 1].start() if k + 1 < len(keys) else len(line)
            rest = line[m.end():end]
            if kind == "calfat":
                a = re.match(r"\W*(\d{1,3})\b", rest)
                if a:
                    extra.setdefault("calfat", int(a[1]))
                continue
            if kind == "kcal":
                if re.search(r"(?:\d,?\d{3}|based on an?|daily)\s*$", before) or re.match(r"\s*(?:a|per)\s+(?:day|gram)|\s*(?:diet|needs)|\s*:?\s*2[.,]?[05]00", rest.lower()):
                    continue
                look = [(rest, 1.0)]
                if k + 1 == len(keys):
                    look += [(x, w) for x, w in zip(lines[n + 1:n + 4], (.7, .55, .35))]
                    up = re.search(r"(?:^|serving|portion)\s*(\d{1,4})\s*$", lines[n - 1], re.I) if n else None
                    if up:
                        look.append((up[1], .5))
                if before.strip() and re.search(r"(?:^|\s)(\d{1,4})\s*$", before):
                    look.append((re.search(r"(\d{1,4})\s*$", before)[1], .45))
                found = 0
                for text, w in look:
                    if w < 1 and w not in (.45, .5) and KEY.search(text.lower()):
                        a = re.match(r"\W*(\d{1,3})\W*$", KEY.split(text.lower())[0] or "")
                        if not a:
                            break
                    for a in re.finditer(r"(?<![\w.,/$#])(\d{1,4}|[OoQ])(?![\w,/]|\.\d)(?!\s*(?:%|g\b|mg|kj|kcal\s*/|m?l\b|fl\b|oz|serv|tsp|tbsp|tea|table|cups?\b|pieces?|slices?|bars?\b|pack|bottle|can\b|scoop|roll|cook|chips|about|in\b|per\b))", text, re.I):
                        v = fnum(a[1])
                        if v <= 1600:
                            cand["kcal"].append((v, w * weight * (1 if not found else .5), None, False))
                            found += 1
                    if found:
                        break
                continue
            got = amounts(rest)
            w = weight
            if not got and k + 1 == len(keys):
                for step, nxt in enumerate(lines[n + 1:n + 3]):
                    stop = KEY.search(nxt.lower())
                    part = nxt[:stop.start()] if stop else nxt
                    if re.match(r"\s*(?:<|less than)?\s*[\dOo]", part, re.I):
                        got = amounts(part)
                        w = weight * (.6 - .2 * step)
                    if got or stop:
                        break
            if not got and re.search(r"(?:^|\s)<?\s*\d+(?:\.\d)?\s?g\s*$", before) and kind in ("p", "fib", "sug"):
                got = amounts(re.search(r"<?\s*\d+(?:\.\d)?\s?g\s*$", before)[0])
                w = weight * .4
            if kind == "pol":
                if got:
                    extra["pol"] = max(extra.get("pol", 0), got[0][0])
                continue
            for v, q, dv, lt in got:
                cand[kind].append((.5 if lt and v == 1 else v, q * w, dv, lt))


SERVING_AT = re.compile(r"s?erv(?:ing|ings|\.)?\s*\.?\s*si[zsv2]e?\b\s*[:.]?|size\s+of\s+serving\s*:?|(?:(?:^|\n)\s*|facts\s+|nutritive\s+)per\s+(?=[\d(])|portion\s+size\s*:?|amount\s+per\s+(?=\d)", re.I)
WEIGHT = re.compile(r"(?<![\d.,/])(\d{1,4}(?:[.,]\d{1,2})?)\s?(g|gr|grams?|gm|ml|milliliters?|m[lI1])\b(?!\s*(?:of|protein))", re.I)
WEIGHT9 = re.compile(r"[(\[]\s*(\d{1,3}(?:[.,]\d)?)[9q]\s*[)\]]|/\s*(\d{1,3})[9q]\s*[)\]]")
OZ = re.compile(r"(?<![\d.,/])(\d{1,2}(?:[.,]\d{1,2})?)\s*(fl\.?\s*oz|fluid\s+ounces?|oz|ounces?)\b", re.I)


def serving(texts):
    """[(sv, su, sl, weight)] candidates for the serving size."""
    out = []
    for text, w in texts:
        for m in SERVING_AT.finditer(text):
            rest = text[m.end():m.end() + 110]
            rest = re.split(r"serv\w*\.?\s+per|servings?\s+in|amount|calor|about\s+\d+\s+serv|%\s*daily|total|satur|trans|sodium|cholest|protein|sugar|\bfat\b|nutrition", rest, flags=re.I)[0]
            line = rest.strip().split("\n")
            for joined, q in ((line[0], 1.0), (" ".join(line[:2]), .7), (" ".join(line[:3]), .5)):
                a = list(WEIGHT.finditer(joined))
                if a:
                    b = next((x for x in a if re.search(r"[(\[][^()\[\]\d]{0,12}$", joined[:x.start()])), a[0])
                    value, unit = fnum(b[1]), "ml" if b[2].lower().startswith("m") else "g"
                    cut = re.split(r"[(\[]", joined)[0].strip() if re.search(r"[(\[]", joined[:b.start()]) else joined[:b.start()].strip()
                    out.append((value, unit, label(cut) or label(re.sub(r"[()\[\]]", " ", joined[b.end():])), w * q))
                    break
                a = WEIGHT9.search(joined)
                if a:
                    out.append((fnum(a[1] or a[2]), "g", label(re.split(r"[(\[]", joined)[0]), w * q * .8))
                    break
                a = re.search(r"[(\[]\s*(\d{1,3})\s*[)\]]", joined)
                if a:
                    out.append((fnum(a[1]), "g", label(re.split(r"[(\[]", joined)[0]), w * q * .5))
                    break
                a = OZ.search(joined)
                if a:
                    fluid = a[2].lower().startswith("fl")
                    out.append((round(fnum(a[1]) * (29.5735 if fluid else 28.3495), 1), "ml" if fluid else "g", label(joined), w * q * .6))
                    break
    if not any(x[1] for x in out):
        # the words "serving size" were lost: take a weight in brackets near the top of the panel
        for text, w in texts:
            lines = text.split("\n")
            top = next((n for n, t in enumerate(lines) if re.search(r"facts|nutritive", t, re.I)), None)
            if top is None:
                continue
            for t in lines[top:top + 13]:
                m = re.search(r"^(?P<l>[^()]{2,40})[(\[]\s*(?P<n>\d{1,3}(?:[.,]\d{1,2})?)\s?(?P<u>g|ml)\b", t, re.I)
                if m and not re.search(r"net|per\s+(?:serve|pouch|container)|fat|sodium|carb", m["l"], re.I):
                    out.append((fnum(m["n"]), "ml" if m["u"].lower() == "ml" else "g", label(m["l"]), .5 * w))
                    break
    return out


def label(text):
    text = re.sub(r"\s+", " ", text or "").strip(" :;,.-*|/•")
    text = re.sub(r"\s*/\s*", "/", text)
    if not re.search(r"[A-Za-z]{2}", text) or len(text) > 45 or not re.match(r"(?:about\s+)?[\d½¼¾⅓⅔A-Za-z]", text):
        return None
    return text


def energy_gap(k, c, p, f, fib, pol):
    """Calories unexplained after label rounding: 0 when the panel adds up."""
    hi = 4 * c + 4 * p + 9 * f
    lo = hi - 4 * min((fib or 0) + pol, c)
    slack = (2.5 if k <= 50 else 5) + (2 if c else 1) + (2 if p else 1) + (4.5 if f >= 5 else 2.3)
    return max(lo - k - slack, k - hi - slack, 0), hi


def dv_ok(kind, value, dv):
    if dv is None or kind not in DAILY:
        return None
    half = .5 if value >= 5 or kind != "f" else .25
    return any(100 * (value - half) / d - 1 <= dv <= 100 * (value + half) / d + 1 for d in DAILY[kind])


def merge(items):
    best = {}
    for v, w, dv, lt in items:
        old = best.get(v)
        if old is None:
            best[v] = [w, dv, 1]
        else:
            old[2] += 1
            old[0] = min(max(old[0], w) + .25 * min(old[0], w), 1.3)
            old[1] = dv if old[1] is None else old[1]
    return sorted(((v, *x) for v, x in best.items()), key=lambda x: -x[1])[:5]


def parse_response(response):
    full = (response.get("fullTextAnnotation") or {}).get("text") or ""
    low = full.lower()
    if not re.search(r"calor|nutrition\s*fact|valeur nutritive", low):
        return None
    texts = full.split("\n")
    starts = [n for n, t in enumerate(texts) if re.search(r"nutrition\s*facts?|amount per serving|serving size", t, re.I)]
    window = texts[max(0, starts[0] - 2):] if starts else texts
    words = Words(response)
    rows = words.rows() if words.ok else []
    cand_t, cand_g, extra = ({k: [] for k in ORDER} for _ in range(3))
    extra = {}
    scan(window, .9, cand_t, extra)
    scan(rows, 1.0, cand_g, extra)
    cand = {k: merge(cand_t[k] + cand_g[k]) for k in ORDER}
    servings = serving([("\n".join(rows), 1.0), ("\n".join(window), .9)])
    flat = " ".join(texts)
    low = flat.lower()
    trace = re.search(r"\bnot?\s?a?\s+significant\s+source\s+of(.{0,220})", low)
    zero = trace[1] if trace else ""
    zero = re.split(r"\.\s|\*|percent|ingredients", zero)[0]
    for kind, word in (("f", r"total fat|(?<!saturated )(?<!sat )(?<!trans )(?<!from )\bfat\b"), ("c", "carbohydrate"), ("fib", "fib"), ("sug", r"(?<!added )sugars?\b"), ("p", "protein")):
        if not cand[kind] and re.search(word, zero):
            cand[kind] = [(0.0, .7, None, 1)]
    if not all(cand[k] for k in ("kcal", "c", "p", "f")):
        found = [k for k in ORDER if cand[k]]
        return {"fail": "missing " + ",".join(k for k in ("kcal", "c", "p", "f") if not cand[k]), "found": found} if len(found) >= 2 else None
    weight_of = {}
    for s in servings:
        k = (s[0], s[1])
        o = weight_of.get(k)
        weight_of[k] = (s[3] + (o[0] if o else 0), (o[1] if o and o[1] else s[2]))
    serve = max(((w, v, u, l) for (v, u), (w, l) in weight_of.items()), default=None)
    if serve:
        # two columns with their own weights: the first column's weight is the one that goes with the numbers read
        column = re.search(r"\bper\s+(?!100)([\w/ ¼½¾⅓⅔.]{1,18}?)\s*\(\s*(\d{1,3})\s*(g|ml)\s*\)", "\n".join(rows), re.I)
        if column and column[3].lower() == serve[2] and abs(float(column[2]) - serve[1]) > .5 and not re.search(r"valeur nutritive", low):
            serve = (serve[0], float(column[2]), serve[2], label(column[1]))
        elif not column:
            # "Per cup | Per can" beside "Serving size 1 can (408g)": the printed weight belongs to the second column, not to the numbers read
            heads = ("\n".join(rows) + "\n" + "\n".join(texts)).lower()
            pair = re.search(r"\bper\s+(?:1\s+)?(?!serv|cont|100)([a-z]{2,10}?)s?\W+per\s+(?:1\s+)?([a-z]{2,10})", heads)
            alone = re.search(r"^per\s+(?:1\s+)?(?!serv|cont|100)([a-z]{2,10}?)s?$", heads, re.M)
            name = (serve[3] or "").lower()
            if pair and not re.search(r"\b" + pair[1], name) or any(m and re.search(r"(?<![\d/.])(?:[2-9]|\d\d)\s+" + m[1], name) for m in (pair, alone)):
                serve = None
    pol = extra.get("pol", 0)
    calfat = extra.get("calfat")
    best = []
    fibs = cand["fib"][:3] or [(None, .5, None, 0)]
    for k in cand["kcal"]:
        for c in cand["c"]:
            for f in cand["f"]:
                for p in cand["p"]:
                    for fib in fibs:
                        if fib[0] is not None and fib[0] > c[0] + 1:
                            continue
                        gap, hi = energy_gap(k[0], c[0], p[0], f[0], fib[0], pol)
                        score = sum(math.log(x[1]) for x in (k, c, f, p, fib))
                        score -= min(gap, 400) / max(12, .06 * max(hi, k[0]))
                        good = bad = 0
                        for kind, x in (("f", f), ("c", c), ("fib", fib), ("p", p)):
                            r = dv_ok(kind, x[0], x[2]) if x[0] is not None else None
                            if r is True:
                                good += 1
                                score += .5
                            elif r is False and kind != "p":
                                bad += 1
                                score -= .7
                        if calfat is not None:
                            if abs(calfat - 9 * f[0]) <= (4.5 if f[0] >= 5 else 2.3) + 6 + .05 * calfat:
                                good += 1
                                score += .4
                            else:
                                bad += 1
                                score -= .4
                        if serve and serve[2] == "g" and c[0] + p[0] + f[0] > serve[1] * 1.03 + 1.5:
                            score -= 1
                        best.append((score, k, c, p, f, fib, gap, hi, good, bad))
    if not best:
        return {"fail": "fibre over carbs", "found": []}
    best.sort(key=lambda x: -x[0])
    score, k, c, p, f, fib, gap, hi, good, bad = best[0]
    rival = next((b[0] for b in best[1:] if any(b[i][0] != best[0][i][0] for i in (1, 2, 3, 4))), None)
    sug = None
    for s in cand["sug"]:
        if s[0] <= c[0] + .6:
            sug = s[0]
            break
    values = [k[0], c[0], p[0], f[0], fib[0], sug]
    dual = bool(re.search(r"per\s+(?:container|package|bottle|pouch|can\b|bag)\W+(?!about)(?!\d*\s*serv)|as\s+prepared|prepared\b.{0,20}\bas\b|with\s+(?:½|1/2|3/4|¾|2/3)\s+cup", re.sub(r"servings?\s+per\s+\w+", " ", low)))
    return {
        "values": values, "sv": serve and serve[1], "su": serve and serve[2], "sl": serve and serve[3], "svw": round(serve[0], 2) if serve else 0,
        "gap": gap, "hi": hi, "dvgood": good, "dvbad": bad, "score": round(score, 2), "margin": round(score - rival, 2) if rival is not None else 9,
        "minw": round(min(x[1] for x in (k, c, p, f)), 2), "both": sum(x[3] >= 2 for x in (k, c, p, f)),
        "dual": dual, "foreign": bool(re.search(r"(?:per|pour|por|je|pro)\s*100\s*(?:g|ml)", low)), "us": bool(re.search(r"nutrition\s*facts|amount\s*(?:per|/)\s*serving|serving\s*size", low)),
        "fr": "valeur nutritive" in low,
        # several panels in one photo (variety packs) give rival calorie counts
        "panels": len(re.findall(r"nutrition\s*facts", low)), "rivals": sum(x[1] >= .85 for x in cand["kcal"]),
    }


# ---- tables printed per 100 g or 100 ml (Europe, North Africa, Latin America, Asia) ----
KEY100 = re.compile(
    r"(?P<sat>satur\w*|saturé\w*|gesätt\w*|verzadigd\w*|sättigte\w*|trans\b|mono\w*|poly\w*)"
    r"|(?P<added>added\s+sugars?|azúcares\s+añadid\w*|polyol\w*|polioles|amid\w*|almid\w*|lactose|bcaa)"
    r"|(?P<sod>\bsel\b|\bsalt\b|\bsal\b|\bsalz\b|\bsale\b|\bzout\b|sodium|sodio|natrium|calcium|vitamin\w*|cholest\w*|potassium|omega)"
    r"|(?P<e>energ\w*|énerg\w*|\bvaleurs?\s+[ée]nerg\w*|brennwert|calor[ií]\w*|kcal\b)"
    r"|(?P<f>mati[èe]res?\s+grasses?|\blipides?\b|\bgrasas?\b|\bgrassi\b|\bfett\b|\bvett?en\b|\bfats?\b|\bgorduras?\b|\btłuszcz\w*|\bgrăsimi\b|\blípidos?\b)"
    r"|(?P<c>\bglucides\b|carboh?idrat\w*|carbohydrates?|hidratos\s+de\s+carbono|kohlenhydrate|koolhydraten|węglowodany|\bcarbs?\b|glúcidos)"
    r"|(?P<fib>fibres?\b|\bfibers?\b|\bfibras?\b|\bfibre\b|ballaststoffe|voedingsvezels?|vezels?|błonnik)"
    r"|(?P<sug>\bsucres?\b|\bsugars?\b|az[úu]cares|a[çc][úu]cares|zuccheri|\bzucker\b|suikers?|cukry)"
    r"|(?P<p>prot[ée][ií]n\w*|eiwei\w*|eiwit\w*|proteín\w*|białko)")
VALUE = re.compile(r"(?P<lt>[<≤]\s*)?(?<![\d.,])(?P<n>\d{1,4}(?:[.,]\d{1,3})?|[Oo](?=[.,]\d|\s?g\b))(?P<rest>[.,]\d{1,2})?\s*(?P<u>%|mg|µg|mcg|kcal|cal\b|kj|g\b|9\b)?", re.I)


def numbers(text):
    out = []
    for m in VALUE.finditer(text):
        unit = (m["u"] or "").lower()
        if unit in ("%", "mg", "µg", "mcg"):
            continue
        n = "0" + (m["rest"] or "") if m["n"] in "Oo" else m["n"]
        out.append((float(n.replace(",", ".")), unit))
    return out


def energy_columns(text):
    """[(kcal, checked against kJ)] left to right."""
    nums = [n for n in numbers(text) if n[1] not in ("g", "9")]
    tagged = [n for n, u in nums if u in ("kcal", "cal")]
    kj = [n for n, u in nums if u == "kj"]
    values = [n for n, _ in nums]
    out = []
    used = set()
    for i, a in enumerate(values):
        for j, b in enumerate(values):
            if i != j and i not in used and j not in used and b >= 8 and abs(a / b - 4.184) < (.12 if b > 30 else .35):
                out.append((min(i, j), b, True))
                used |= {i, j}
                break
    out.sort()
    got = [(b, t) for _, b, t in out]
    return got or [(n, False) for n in tagged if n not in kj]


def parse_per100(response):
    full = (response.get("fullTextAnnotation") or {}).get("text") or ""
    low = full.lower()
    head = re.search(r"100\s?(g|ml|m[lI1])\b", low)
    if not head or not re.search(r"kcal|kj|kilocal|calor", low):
        return None
    words = Words(response)
    if not words.ok:
        return None
    best = None
    for lines in (words.rows(), full.split("\n")):
        text = "\n".join(lines).lower()
        keys = list(KEY100.finditer(text))
        rows = {}
        energy = []
        for k, m in enumerate(keys):
            kind = m.lastgroup
            if kind in ("sat", "added", "sod"):
                continue
            end = keys[k + 1].start() if k + 1 < len(keys) else m.end() + 90
            part = text[m.end():min(end, m.end() + 110)]
            if kind == "e":
                if "nutri" in part[:3]:
                    continue
                got = energy_columns(part)
                if got and (not energy or (got[0][1] and not energy[0][1])):
                    energy = got
                continue
            got = [n for n, u in numbers(part.split("\n")[0] if re.search(r"\d", part.split("\n")[0]) else part) if u in ("", "g", "9")]
            if got and kind not in rows:
                rows[kind] = got
        if not energy:
            energy = [x for x in energy_columns(" ".join(re.findall(r"[\d.,]+\s*k(?:cal|j)", text))) if x[1]]
        if not energy or not all(k in rows for k in "cpf"):
            continue
        for col in range(min(2, len(energy))):
            if any(len(rows[k]) <= col for k in "cpf"):
                continue
            kcal, tied = energy[col]
            v = [kcal] + [rows[k][col] for k in "cpf"]
            v += [rows[k][col] if k in rows and len(rows[k]) > col else None for k in ("fib", "sug")]
            if v[4] is not None and v[4] > 60 or v[5] is not None and v[5] > v[1] + .5:
                v[4 if v[4] is not None and v[4] > 60 else 5] = None
            hi = 4 * v[1] + 4 * v[2] + 9 * v[3] + 2 * (v[4] or 0)
            lo = 4 * v[1] + 4 * v[2] + 9 * v[3] - 4 * min(v[4] or 0, v[1])
            gap = max(lo - kcal, kcal - hi, 0)
            quality = (2 if tied else 0) + (2 if gap <= 3 + .04 * hi else 0 if gap <= 6 + .1 * hi else -5)
            quality += 1 if hi > 8 else 0
            if v[1] + v[2] + v[3] > 101 or kcal > 905:
                quality = -9
            # the first column is per 100 unless the heading puts the portion first
            portion = re.search(r"(?:portion|serving|porci[óo]n|porzione|portie|por\s+raci[óo]n|per\s+serve|sachet|per\s+pack|unité|bar\b|pot\b)", low)
            order = 0
            if len(energy) > 1:
                hundred = [m.start() for m in re.finditer(r"100\s?(?:g|m[l1i])\b", low)]
                first = energy[0][0] < energy[1][0] * 1.001 and portion and min(hundred) > portion.start()
                order = 1 if first and hi else 0
                if col != order:
                    continue
            if best is None or quality > best[0]:
                size = re.search(r"(?:portion|serving|serve|porci[óo]n|porzione|portie|raci[óo]n)[^\d\n]{0,25}(\d{1,3}(?:[.,]\d)?)\s?(g|ml)\b", low)
                best = (quality, v, gap, hi, tied, len(energy) > 1, size)
    if not best or best[0] < 2:
        return None
    quality, v, gap, hi, tied, two, size = best
    sv = float(size[1].replace(",", ".")) if size and size[1] != "100" else None
    return {"per100": v, "sv": sv, "su": size[2] if sv else ("ml" if head[1].startswith("m") else "g"), "sl": None,
            "gap": round(gap, 2), "hi": round(hi, 1), "tied": tied, "two": two, "quality": quality}
