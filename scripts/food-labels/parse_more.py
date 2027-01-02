"""Second look at photos parse_label.py could not read: other languages, split panels, supplements.

parse_more(response) -> list of readings, each {"rule", "values": [kcal, carbs, protein, fat, fibre, sugar], "sv", "su", "sl", "per100": bool, "zero": [...]}.
Every rule is strict: the numbers must satisfy the label's own arithmetic, and a second set that also fits means no reading.
"""
import re

import parse_label as P

NUTRIENT = ("kcal", "c", "p", "f", "fib", "sug")

# ---- tables per 100 g / 100 ml in any language we can name ----
WORD = [
    ("sat", r"satur\w*|saturé\w*|ges[äa]tt\w*|verzadigd\w*|nasycen\w*|nasýten\w*|nasičen\w*|zasićen\w*|zasicen\w*|telített\w*|насич\w*|насыщ\w*|наситен\w*|doymuş|doymus|tyydytt\w*|mettede?|mättat|mættede|küllastunud|piesātināt\w*|sočiųjų|κορεσμέν\w*|مشبع\w*|רווי\w*|飽和\w*|饱和\w*|포화\w*|\btrans\b|trans\w*|mono\s?\w*|poly\s?\w*|mono-?\s?nenasy\w*|omega\W?\d?|อิ่มตัว"),
    ("other", r"\bpolyol\w*|\bpolioli?\w*|поліол\w*|amid\w*|stärke|starch|almid\w*|škrob|skrob|lactose|laktos\w*|added\s+sugars?|sucres\s+ajout\w*|azúcares\s+añad\w*|erythrit\w*|erytrit\w*|gluten"),
    ("salt", r"\bsel\b|\bsalt\b|\bsal\b|\bsalz\b|\bsale\b|\bzout\b|\bsůl\b|\bsoľ\b|\bsol\b|\bsó\b|\bsare\b|\btuz\b|\bsuola\b|\bsool\b|\bsāls\b|\bdruska\b|\bsól\b|соль|сіль|сол\b|αλάτι|sodium|sodio|sódio|natrium|natri\b|ملح|صوديوم|נתרן|ナトリウム|食塩\w*|钠|鈉|나트륨|โซเดียม|calcium|calcio|kalcium|vit[aá]m\w*|cholest\w*|colest\w*|potass\w*|magnes\w*|\biron\b|hierro|콜레스테롤"),
    ("e", r"energ\w*|énerg\w*|enerj\w*|brennwert|\bvaleur\s+[ée]nerg\w*|calor[ií]\w*|калори\w*|energet\w*|энерг\w*|енерг\w*|ενέργεια|ενεργ\w*|طاقة|الطاقة|سعرات|حرارية|אנרגיה|קלוריות|エネルギー|熱量|热量|能量|열량|พลังงาน"),
    ("f", r"mati[èe]res?\s+grasses?|\blipides?\b|\blipids?\b|\bgrasas?\b|\bgrassi\b|\bfett\b|\bfedt\b|\bvett?en\b|\bvet\b|\bfats?\b|\bgorduras?\b|\btłuszcz\w*|\bgr[ăa]simi\b|\blípidos?\b|\btuky\b|\btuk\b|\bmasti\b|\bmaščob\w*|\bzsír\w*|\bya[ğg]\b|\brasva\w*|\btauki\b|\briebal\w*|жиры?|жири|мазнин\w*|λιπαρ\w*|دهون|دهنيات|الدهون|שומן|שומנים|脂質|脂肪|지방|ไขมัน\w*"),
    ("c", r"\bglucides\b|\bcarboh?[iy]drat\w*|carbohydrates?|hidratos\s+de\s+carbono|kohlenhydrate?n?|koolhydra\w*|węglowodan\w*|\bcarbs?\b|glúcidos|\bglucide\b|sacharid\w*|ugljikohidrat\w*|ugljeni\s+hidrat\w*|ogljikov\w*\s+hidrat\w*|szénhidrát\w*|karbo[nh]\w*drat\w*|karbonhidrat|kolhydrat\w*|kulhydrat\w*|hiilihydraat\w*|süsivesiku\w*|og[lļ]hidrāt\w*|angliavandeni\w*|углевод\w*|вуглевод\w*|въглехидрат\w*|υδατάνθρακ\w*|كربوهيدرات|الكربوهيدرات|פחמימות|炭水化物|碳水化合物|탄수화물|คาร์โบไฮเดรต"),
    ("fib", r"\bfibres?\b|\bfibers?\b|\bfibras?\b|ballaststoffe?|voedingsvezels?|\bvezels?\b|błonnik|vláknin\w*|\bvlakna\b|vlaknin\w*|\brost\b|\blif\b|kuitu\w*|kostfiber|kiudain\w*|šķiedrvielas|skaidul\w*|клетчатк\w*|клітковин\w*|пищевые\s+волокна|влакнин\w*|харчові\s+волокна|εδώδιμες\s+ίνες|ألياف|الألياف|סיבים|食物繊維|膳食纤维|식이섬유|ใยอาหาร"),
    ("sug", r"\bsucres?\b|\bsugars?\b|az[úu]cares|a[çc][úu]cares|zuccheri|\bzucker\b|\bsuikers?\b|\bcukry\b|\bcukr[uy]\b|\bcukrok\b|šećer\w*|secer\w*|sladkor\w*|zaharuri|\bşeker\w*|\bseker\w*|sokeri\w*|sukker\w*|socker\w*|suhkrud|cukuri|cukr\w*|сахар\w*|цукр\w*|цукор|захар\w*|σάκχαρα|سكر|سكريات|סוכר\w*|糖質|糖類|糖\b|당류|น้ำตาล"),
    ("p", r"prot[ée][ií]n\w*|proteín\w*|eiwei(?:ß|ss)\w*|eiwit\w*|białk\w*|b[íi]lkovin\w*|bielkovin\w*|bjelančevin\w*|beljakovin\w*|belančevin\w*|fehérj\w*|valgud|olbaltumviel\w*|baltym\w*|белки?|білки?|белтъ\w*|протеин\w*|πρωτε[ΐϊι]ν\w*|بروتين\w*|البروتين|חלבון\w*|たんぱく質|蛋白質|蛋白质|단백질|โปรตีน"),
]
KEY = re.compile("|".join(f"(?P<{k}>{v})" for k, v in WORD), re.I)
NUM = re.compile(r"(?P<lt>[<≤＜]\s*)?(?<![\d.,])(?P<n>\d{1,4}(?:[.,]\s?\d{1,3})?|[OoθΘ](?=[.,]\d|\s?[gqгα]\b|\s?9\b))(?P<rest>[.,]\d{1,2})?\s?(?P<u>%|mg|мг|µg|μg|mcg|ug|kcal|ccal|ккал|cal\b|kj|кдж|g(?:r|ram)?\b|г(?:р)?\b|q\b|غ|克)?", re.I)
HUNDRED = re.compile(r"100\s?(?:g|gr|ml|m[lI1]|г|мл|גרם|مل|غ|جم|克|毫升)(?![a-z])", re.I)


def energies(text):
    """Every kcal confirmed by a kJ number beside it, in reading order."""
    got, nums = [], []
    for m in NUM.finditer(text):
        u = (m["u"] or "").lower()
        if u in ("", "kcal", "ccal", "ккал", "cal", "kj", "кдж", "g", "q") and m["n"][0].isdigit():
            nums.append((float(re.sub(r"\s", "", m["n"]).replace(",", ".")), "j" if u in ("kj", "кдж") else "c" if u not in ("", "g", "q") else ""))
    for i, (a, ua) in enumerate(nums):
        for b, ub in nums[max(0, i - 5):i + 6]:
            if b >= 8 and ua != "c" and ub != "j" and (ua or ub) and abs(a / b - 4.184) < (.06 if b > 60 else .12 if b > 30 else .3) and b not in got:
                got.append(b)
    return got


def grams(text, limit=3):
    """Options for each gram amount in the text: [([2.7, 2.79], has unit, less than), ...]; a trailing 9 is often a misread g."""
    out = []
    for m in NUM.finditer(text):
        u = (m["u"] or "").lower()
        if u in ("%", "mg", "мг", "µg", "μg", "mcg", "ug", "kcal", "ccal", "ккал", "cal", "kj", "кдж"):
            continue
        raw = re.sub(r"\s", "", m["n"])
        v = 0.0 if raw[0] in "OoθΘ" else float(raw.replace(",", "."))
        if raw[0] in "OoθΘ" and m["rest"]:
            v = float("0" + m["rest"].replace(",", "."))
        unit = u in ("g", "gr", "gram", "г", "гр", "q", "غ", "克")
        options = [v]
        if not unit:
            if re.search(r"\d9$", raw):
                options = [float(raw[:-1].rstrip(".,").replace(",", ".")), v]
            elif raw == "9" and re.search(r"[OoθΘ]\s*$", text[:m.start()]):
                options, unit = [0.0], True
        out.append((options, unit, bool(m["lt"])))
        if len(out) >= limit:
            break
    return out


def fits(kcal, c, p, f, fib):
    """Calories agree with the macros, under the EU rule (fibre beside carbs, 2 kcal/g) or the US one (fibre inside carbs)."""
    base = 4 * c + 4 * p + 9 * f
    slack = 2 + .025 * max(kcal, base)
    if fib is None:
        # the label need not list its fibre, which then shows as calories left over
        return -slack <= kcal - base <= 2 + .1 * kcal
    return -slack <= kcal - base <= 2 * fib + slack or (fib and base - 4 * min(fib, c) - slack <= kcal <= base + slack)


def column(text, run, rows):
    """Row names listed together, then as many numbers in the same order."""
    order = [m.lastgroup for m in run]
    if any(order.count(k) != 1 for k in "cpf"):
        return
    values = []
    for t in text[run[-1].end():run[-1].end() + 160].split("\n"):
        if not t.strip():
            continue
        if KEY.search(t):
            break
        if re.search(r"k\s?j|kcal|ккал|кдж", t, re.I):
            values.append(None)
            continue
        got = grams(t, 1)
        if got:
            values.append(got[0])
        elif re.search(r"mg|мг", t):
            values.append("mg")
        elif values:
            break
    names = order
    if None not in values:
        names = [k for k in order if k != "e"]
    if len(values) != len(names):
        return
    for k, v in zip(names, values):
        if k in rows and isinstance(v, tuple):
            rows[k].append([v])


def per100(response):
    """([value sets that fit], [kcal numbers], text)"""
    full = (response.get("fullTextAnnotation") or {}).get("text") or ""
    if not HUNDRED.search(full):
        return None
    words = P.Words(response)
    ways = [full.split("\n")] + ([words.rows()] if words.ok else [])
    kcals = []
    for lines in ways:
        for k in energies("\n".join(lines)):
            if k not in kcals and not 1950 <= k <= 2050:
                kcals.append(k)
    if not kcals:
        # no kJ beside it: a single number marked kcal will do, if the arithmetic then fits
        alone = {float(m[1].replace(",", ".")) for m in re.finditer(r"(?<![\d.,])(\d{2,3}(?:[.,]\d{1,2})?)\s?(?:kcal|ккал|cal\b)", full, re.I)}
        kcals = [k for k in alone if k >= 20] if len(alone) <= 2 else []
    found = []
    for way, lines in enumerate(ways if kcals else []):
        text = "\n".join(lines)
        keys = list(KEY.finditer(text))
        rows = {k: [] for k in ("c", "p", "f", "fib", "sug", "sat")}
        kinds = [m.lastgroup for m in keys]
        for i, m in enumerate(keys):
            # Arabic labels use the word for sugars for carbohydrates too, beside "glucides"
            if kinds[i] == "sug" and i and kinds[i - 1] == "c" and re.match("سكر", m[0]) and not re.search(r"\d|\n", text[keys[i - 1].end():m.start()]):
                kinds[i] = "c"
        for i, m in enumerate(keys):
            kind = kinds[i]
            if kind not in rows:
                continue
            # translations of one row name follow each other: take the numbers after the last of them
            j = i
            while j + 1 < len(keys) and kinds[j + 1] == kind and not re.search(r"\d", text[keys[j].end():keys[j + 1].start()]):
                j += 1
            end = keys[j + 1].start() if j + 1 < len(keys) else keys[j].end() + 60
            got = grams(text[keys[j].end():min(end, keys[j].end() + 90)])
            if got and len(rows[kind]) < 3:
                rows[kind].append(got)
        if way == 0:
            run = []
            for m in keys:
                if run and re.search(r"\d\s?(?:g\b|г\b|9\b|kcal|kj)", text[run[-1].end():m.start()], re.I):
                    column(text, run, rows)
                    run = []
                if not run or m.lastgroup != run[-1].lastgroup:
                    run.append(m)
                else:
                    run[-1] = m
            if run:
                column(text, run, rows)
        if not (rows["c"] and rows["p"] and rows["f"]):
            continue
        for col in (0, 1):
            def pick(kind):
                return [o for got in rows[kind] if len(got) > col for o in got[col][0]]

            less = {k: {o for got in rows[k] if len(got) > col and got[col][2] for o in got[col][0]} for k in "cpf"}
            sat = pick("sat")
            for kcal in kcals:
                for c in pick("c"):
                    for p in pick("p"):
                        for f in pick("f"):
                            if c + p + f > 101 or kcal > 905 or (sat and min(sat) > f + .05):
                                continue
                            for fib in pick("fib") or [None]:
                                low = [x / 2 if x <= 1 and x in less[k] else x for k, x in (("c", c), ("p", p), ("f", f))]
                                if fib is not None and fib > 60 or not fits(kcal, *low, fib) and not fits(kcal, c, p, f, fib):
                                    continue
                                sug = next((s for s in pick("sug") if s <= c + .05), None)
                                v = [kcal] + [.5 if x == 1 and x in less[k] else x for k, x in (("c", c), ("p", p), ("f", f))]
                                found.append(v + [fib, sug])
    if not found and kcals:
        found = in_order(full, kcals)
    return found, kcals, full


def in_order(full, kcals):
    """Numbers torn from their names: European labels must list fat, saturates, carbohydrate, sugars, (fibre,) protein, salt in that order."""
    kinds = {m.lastgroup for m in KEY.finditer(full)}
    if not {"f", "c", "p", "salt", "sug"} <= kinds or "sat" not in kinds and "fatty" not in full.lower():
        return []
    got = [(o, lt) for o, unit, lt in grams(full, 200) if unit or lt or len(o) > 1]
    found = {}
    for stride in (1, 2):
        for i in range(len(got)):
            for names in (("f", "sat", "c", "sug", "fib", "p", "salt"), ("f", "sat", "c", "sug", "p", "salt")):
                if ("fib" in names) != ("fib" in kinds):
                    continue
                run = got[i:i + stride * len(names):stride]
                if len(run) < len(names):
                    continue
                row = dict(zip(names, run))
                for f in row["f"][0]:
                    for sat in row["sat"][0]:
                        for c in row["c"][0]:
                            for sug in row["sug"][0]:
                                for p in row["p"][0]:
                                    for fib in row["fib"][0] if "fib" in names else [0]:
                                        if sat > f or sug > c or f + c + p > 101 or f + c + p < 3 or min(row["salt"][0]) > 15:
                                            continue
                                        for kcal in kcals:
                                            base = 4 * c + 4 * p + 9 * f + 2 * fib
                                            if abs(kcal - base) <= 1.5 + .02 * kcal:
                                                found[(kcal, c, p, f)] = [kcal, c, p, f, fib if "fib" in names else None, sug]
    return list(found.values())


PORTION = re.compile(r"당|portion|porzion|porci|porsj|porcj|порц|serving|serveer|annos|dose\b|dosis|stück|حصة", re.I)


def per_portion(full, v):
    """Signs that the only column read is the one for a portion, not the one for 100 g."""
    low = full.lower()
    numbers = lambda unit: {float(m[1].replace(",", ".")) for m in re.finditer(r"(?<![\d.,])(\d{1,4}(?:[.,]\d{1,2})?)\s?" + unit, low)}
    sizes = {s for s in numbers(r"(?:(?:g|gr|ml|г|мл)\b|克|毫升)") if 2 <= s <= 1000 and s != 100 and s not in v}
    top = sorted(v[1:4])[-2:]
    grams_printed = numbers(r"(?:(?:g|gr|г)\b|克)") - {100.0}
    energy = {k / 4.184 for k in numbers(r"(?:kj|кдж)") if k not in (8400, 8360)} | {k for k in numbers(r"(?:kcal|ккал)") if k != 2000}
    near = lambda n, pool, slack: any(abs(g - n) <= .03 * g + slack for g in pool)
    # its two largest nutrients, or its energy, are also printed at the size they would have in 100 g
    for s in sizes:
        if s < 100 and all(near(m * 100 / s, grams_printed, .05) for m in top if m):
            return True
        if s > 100 and near(v[0] * 100 / s, energy, 1) and all(near(m * 100 / s, grams_printed, .05) for m in top if m):
            return True
    # more grams of nutrients than any small portion weighs: this is the 100 g column
    if sum(v[1:4]) > 1.05 * max((s for s in sizes if s < 100), default=0) + 1 and sum(v[1:4]) > 40:
        return False
    # a larger energy is printed, and no portion above 100 g explains it
    if any(n > v[0] * 1.06 + 1 and not any(s > 100 and abs(n - v[0] * s / 100) <= .03 * n + 1 for s in sizes) for n in energy):
        return True
    return not re.search(r"(?:kj|кдж)", low) and bool(PORTION.search(low)) and any(s != 100 for s in sizes)


def read_per100(response):
    got = per100(response)
    if not got or not got[0]:
        return []
    sets, kcals, full = got
    groups = {}
    for v in sets:
        groups.setdefault(v[0], set()).add(tuple(v[:4]))
    if any(len(g) > 1 for g in groups.values()) or len(groups) > 2:
        return []
    if len(groups) == 1:
        if len(kcals) > 1:
            return []
        v = sets[0]
    else:
        # two columns, per 100 and per portion: the portion weight printed on the label must turn one into the other
        a, b = (next(iter(g)) for g in groups.values())
        ratio = a[0] / b[0] if b[0] else 0
        if ratio <= 0 or any(abs(x - ratio * y) > .06 * x + .6 * max(ratio, 1) for x, y in zip(a, b)):
            return []
        sizes = {float(m[1].replace(",", ".")) for m in re.finditer(r"(?<![\d.,])(\d{1,3}(?:[.,]\d)?)\s?(?:g|gr|ml|г|мл)\b", full.lower())} - {100.0}
        hit = [h for h, o in ((a, b), (b, a)) if any(abs(o[0] - h[0] * s / 100) <= .6 + .01 * o[0] for s in sizes if s >= 5)]
        if len(hit) != 1:
            return []
        v = next(s for s in sets if s[0] == hit[0][0])
    if max(v[1:4]) == 0 or v[0] < 4 or len(groups) == 1 and per_portion(full, v):
        return []
    # sugars of the whole beside added sugars, or a row name printed twice: keep neither
    v = v[:4] + [next(iter(s)) if len(s := {o[n] for o in sets if o[0] == v[0]}) == 1 else None for n in (4, 5)]
    unit = HUNDRED.findall(full)
    ml = sum(bool(re.search(r"m|м|مل|毫", re.sub(r"100|gram", "", u.lower()))) for u in unit)
    return [{"rule": "per100", "values": v, "sv": 100, "su": "ml" if ml * 2 > len(unit) else "g", "sl": None, "per100": True, "zero": []}]


# ---- US panels whose calories stand apart from the word, or whose top lines come before the title ----
NAMES = [  # names the OCR cut or bent
    (re.compile(r"(?m)^\W*(?:[pf]?r?[o0]?t?ein|p[a-z]{2,4}ein|pro[a-z]{1,2}in)s?(?=\s*(?:<\s*)?\d|\s*$)", re.I), "Protein"),
    (re.compile(r"(?:protein\s*/\s*)?prote[íìi]nas?\b", re.I), "Protein"),
    (re.compile(r"(?m)^\W*(?:t\w{0,4}\s+)?[cg]?[a-z]?r?bo[hn]?[a-z]{0,2}[dt]r?[a-z]{2,4}s?\b(?=\s*(?:<\s*)?\d|\s*$)", re.I), "Total Carbohydrate"),
    (re.compile(r"(?m)^\W*(?:t?o?ta?[l!1i]|total)\s+fa[tl]?(?=\s*(?:<\s*)?\d)", re.I), "Total Fat"),
]


def reorder(response, extra=None):
    """The same OCR with the lines before the title moved behind the rest."""
    full = (response.get("fullTextAnnotation") or {}).get("text") or ""
    for pattern, name in NAMES:
        full = pattern.sub(name, full)
    lines = [re.sub(r"(\d),(?=\s|$)", r"\1 ;", t) for t in full.split("\n")]
    at = next((n for n, t in enumerate(lines) if re.search(r"nutrition\s*facts?|amount per serving|serving size", t, re.I)), 0)
    lines = lines[max(0, at - 2):] + lines[:max(0, at - 2)]
    if extra is not None:
        lines.insert(min(2, len(lines)), f"Calories {extra}")
    return {**response, "fullTextAnnotation": {"text": "\n".join(lines)}}


def good_us(r):
    """The checks a retried panel has to pass: exact arithmetic and two percentages that fit, or one if all else is clear."""
    if not r or "values" not in r:
        return False
    clear = r["minw"] >= .9 and r["margin"] >= 1.5 and r["hi"] >= 30
    return r["gap"] == 0 and r["dvgood"] >= (1 if clear else 2) and r["dvbad"] == 0 and r["minw"] >= .6 and r["margin"] >= 1 \
        and not r["dual"] and not (r["panels"] >= 2 and r["rivals"] >= 2) and not (r["foreign"] and not r["us"])


def read_us(response):
    full = (response.get("fullTextAnnotation") or {}).get("text") or ""
    low = full.lower()
    if not re.search(r"nutrition\s*facts?|valeur nutritive", low) or "supplement facts" in low:
        return []
    r, rule = P.parse_response(reorder(response)), "moved"
    if r and r.get("fail") == "missing kcal":
        words = P.Words(response)
        if not words.ok:
            return []
        heights = sorted(w[3] for w in words.w)
        usual = heights[len(heights) // 2]
        tall = {int(w[0]) for w in words.w if re.fullmatch(r"\d{1,3}", w[0]) and w[3] >= 1.5 * usual}
        near = {int(m[1]) for m in re.finditer(r"(?:calories|per serving|par portion|calorías)\W{0,4}(\d{1,3})(?![\d.,]*\s*(?:%|g\b|mg))", low)}
        # a number standing alone below the word "Calories"; small ones prove too little
        at = low.find("calories")
        alone = {int(m[1]) for m in re.finditer(r"(?m)^\W{0,2}(\d{1,3})(?=$|\s+(?:%|[a-z*]{2,}))", low[max(0, at - 200):at + 500])} if at >= 0 else set()
        fit = {}
        for n in tall | near | {n for n in alone if n >= 40 or n == 0}:
            if n % 5:
                continue
            t = P.parse_response(reorder(response, n))
            if good_us(t) and t["values"][0] == n:
                fit[n] = t
        if len(fit) != 1:
            return []
        r, rule = next(iter(fit.values())), "calories apart"
    if not good_us(r):
        return []
    return [{"rule": rule, "values": r["values"], "sv": r["sv"], "su": r["su"], "sl": r["sl"], "per100": False, "zero": []}]


# ---- Supplement Facts: US rules forbid listing a nutrient whose amount rounds to zero, so one that is absent is 0 ----
NAMED = {"kcal": r"calor", "c": r"carb", "p": r"prot[ei]", "f": r"\bfat\b|\blipid", "fib": r"fib(?:er|re)", "sug": r"sugar"}


def read_supplement(response):
    full = (response.get("fullTextAnnotation") or {}).get("text") or ""
    low = full.lower()
    at = re.search(r"supplement\s*facts", low)
    if not at or len(re.findall(r"supplement\s*facts", low)) > 1 or "nutrition facts" in low:
        return []
    if not re.search(r"serving\s*size", low) or not re.search(r"amount\s*per|%\s?d(?:aily|v)", low):
        return []
    # the end of the panel has to be in the picture too
    if not re.search(r"not\s+established|other\s+ingredients|percent\s+daily|daily\s+values?\s*(?:\(dv\)\s*)?(?:are|is)\s+based|\bdaily value\W{0,3}not", low):
        return []
    if re.search(r"amino|whey|collagen|creatine|bcaa|leucine|mct|protein\s+blend", low) and not re.search(r"\bprotein\W{0,4}\D{0,6}\d", low):
        return []
    body = re.split(r"other\s+ingredients|ingredients\s*:", low[at.start():])[0] + "\n" + low[:at.start()]
    body = re.sub(r"2[,.]?000\s*-?\s*calorie|calories?\s+(?:a\s+day|diet)|fatty\s+acids?", " ", body)
    words = P.Words(response)
    cand, extra = {k: [] for k in P.ORDER}, {}
    P.scan(re.sub(r"(\d),(?=\s|$)", r"\1 ;", full).split("\n"), .9, cand, extra)
    if words.ok:
        P.scan(words.rows(), 1.0, cand, extra)
    zero, pick = [], {}
    for k in P.ORDER:
        got = P.merge(cand[k])
        main = k in ("kcal", "c", "p", "f")
        if re.search(NAMED[k], re.sub(r"sugar\s+alcohol", "", body)):
            if not got or got[0][1] < .5 or (main and len(got) > 1 and got[1][1] > .7 * got[0][1]):
                return []
            pick[k] = got[0][0]
        else:
            pick[k] = 0.0 if main else None
            if main:
                zero.append(k)
    if "kcal" in zero and len(zero) < 4:
        return []
    gap, _ = P.energy_gap(pick["kcal"], pick["c"], pick["p"], pick["f"], pick["fib"], extra.get("pol", 0))
    if gap > 0 or pick["kcal"] > 400:
        return []
    size = max(((w, v, u, l) for v, u, l, w in P.serving([(full, 1.0)])), key=lambda s: s[0], default=None)
    if size and size[2] == "g" and pick["c"] + pick["p"] + pick["f"] > size[1] * 1.05 + 1.5:
        size = None
    return [{"rule": "supplement, nothing listed" if len(zero) == 4 else "supplement", "values": [pick[k] for k in NUTRIENT],
             "sv": size and size[1], "su": size and size[2], "sl": size and size[3], "per100": False, "zero": zero}]


def parse_more(response):
    return read_us(response) + read_supplement(response) + read_per100(response)


# ---- net contents, for servings that are the whole package ----
NET = re.compile(r"(?<![\d.,/])(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:(us\s*)?fl\.?\s*o[zg]\b\.?|fluid\s+ounces?|(ml|m[lI1])\b|(liters?|litres?|l)\b|(g|grams?)\b|(oz)\b)", re.I)


BOTTLES = {6.75, 7.5, 8.4, 8.45, 10, 11, 11.2, 11.5, 12, 13.5, 13.7, 13.9, 14, 15, 15.2, 16, 16.9, 17, 18, 18.5, 19.2, 20, 23, 23.9}


def net_contents(text):
    """Pairs that confirm each other, such as "12 FL OZ (355 mL)" or "2.1 oz (60 g)": [(amount, "ml" or "g")]."""
    got = []
    for a in NET.finditer(text):
        ounce = re.search(r"o[zg]|ounce", a[0], re.I)
        if not ounce:
            continue
        fluid = bool(re.search(r"fl", a[0], re.I))
        for b in NET.finditer(text[max(0, a.start() - 30):a.end() + 30]):
            if re.search(r"o[zg]\b|ounce", b[0], re.I):
                continue
            n, first = float(b[1].replace(",", ".")), float(a[1].replace(",", "."))
            if b[4]:
                n *= 1000
            unit = "g" if b[5] else "ml"
            if first > 0 and n >= 5 and abs(n / (first * (29.57 if unit == "ml" else 28.35)) - 1) < .025 and (unit == "ml") == fluid:
                if (n, unit) not in got:
                    got.append((n, unit))
    if not got:
        # a lone "12 FL OZ" counts when it is a size cans and bottles come in
        for a in NET.finditer(text):
            n = float(a[1].replace(",", "."))
            if re.search(r"fl", a[0], re.I) and n in BOTTLES and (ml := round(n * 29.57), "ml") not in got:
                got.append((ml, "ml"))
    return got


WHOLE = re.compile(r"(?m)(?:^|[^\d/.,-])(?:1|one)\s*\|?\s*(can|bottle|package|pkg|pack|bag|container|pouch|carton|tray|bowl)\b(?!\s*(?:=|contains))", re.I)


def whole_package(text):
    """The word on the label when one serving is the whole package ("1 can"), else None."""
    low = text.lower()
    at = re.search(r"serv\w*[.,]?\s*size|facts", low)
    if not at:
        return None
    one = False
    for m in re.finditer(r"(?:about\s+)?(\d+(?:\.\d+)?)\s*serv\w*\.?\s*per|serv\w*\.?\s*per\s*(?:container|package|bottle|can|bag)\W{0,4}(?:about\s+)?(\d+(?:\.\d+)?)|servings\W{1,3}(?:about\s+)?(\d+)", low):
        if float(m[1] or m[2] or m[3]) != 1 or "about" in m[0]:
            return None
        one = True
    # a second column of numbers: the reading may be the one per cup
    if re.search(r"(?<!servings )(?<!serving )per\s+(?:container|package|bottle|can|bag|pouch|carton|pack|tray|bowl)\b", low):
        return None
    if re.search(r"multi-?pack|variety\s+pack|\b\d+\s*(?:-|ct\b|count\b|pack\b|pk\b|cans\b|bottles\b|bags\b|pouches\b|packages\b|x\s*\d)", low):
        return None
    m = WHOLE.search(re.sub(r"\n", " ", text[at.start():at.start() + 260]))
    return m[1].lower() if m else "package" if one else None
