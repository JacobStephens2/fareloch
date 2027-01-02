"""Cut the nutrition panel out of each product's best photo and lay panels on sheets to read by eye.

usage: make-sheets.py LIST.jsonl OCRDIR EXCLUDE.txt SHEETDIR FIRST COUNT [--skip READINGS.jsonl] [--codes FILE] [--dense]
The panel is found and turned upright with the OCR word positions. Writes sNNN.jpg
(six numbered panels each, twelve with --dense) and sheets.json saying which barcode and photo each number is.
"""
import gzip, io, json, math, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, ImageDraw, ImageFont, ImageOps

BASE = "https://openfoodfacts-images.s3.eu-west-3.amazonaws.com/"
WORDS = re.compile(r"^(?:nutrition\w*|valeurs?|nutritive|calor\w+|kcal|kj|energ\w+|[ée]nergie|protein\w*|prot[ée]in\w*|carb\w*|glucides|lipides|fat|fats|mati[èe]res|grasses?|gras|satur\w+|fib(?:er|re|res)|sugars?|sucres|sodium|cholesterol|serving|servings|trans|daily|dietary|total|sel|salt|grasas?|az[úu]cares|eiwit\w*|fett|zucker|eiwei\w*|brennwert|kohlenhydrate|بروتين\w*|دهون|سكر\w*|طاقة|الطاقة)$", re.I)


def load(key):
    p = key.split("/")
    code = "".join(p[1:-1])
    try:
        return json.loads(gzip.open(f"{OCR}/{code[-2:]}/{code}_{p[-1]}").read())["responses"][0]
    except Exception:
        return {}


def best_photo(row):
    best = (0, None, None, 0)
    for key in row[-1]:
        n = key.split("/")[-1].split(".")[0]
        hits, sx, sy = [], 0, 0
        for a in load(key).get("textAnnotations", [])[1:]:
            v = [(q.get("x", 0), q.get("y", 0)) for q in a["boundingPoly"]["vertices"]]
            if WORDS.match(a["description"]) and len(v) == 4:
                hits.append((a["description"].lower(), v))
                sx += v[1][0] - v[0][0]
                sy += v[1][1] - v[0][1]
        kinds = len({h[0][:4] for h in hits})
        score = kinds + (.01 * int(n) if n.isdigit() and int(n) < 90 else 0)
        if kinds >= 3 and score > best[0]:
            best = (score, key, hits, round(math.degrees(math.atan2(sy, sx))))
    return best


def panel(row, size, edge=.3):
    score, key, hits, angle = best_photo(row)
    if not key:
        return None
    url = BASE + key.replace(".json.gz", ".jpg")
    raw = subprocess.run(["curl", "-s", "-f", "--retry", "2", url], capture_output=True).stdout
    try:
        im = Image.open(io.BytesIO(raw))
        im = im.convert("RGB")
    except Exception:
        return None
    xs = [x for _, v in hits for x, _ in v]
    ys = [y for _, v in hits for _, y in v]
    if max(xs) > im.width * 1.02 or max(ys) > im.height * 1.02:
        im = ImageOps.exif_transpose(im)
    xs.sort(); ys.sort()
    trim = len(xs) // 40
    x0, x1, y0, y1 = xs[trim], xs[-1 - trim], ys[trim], ys[-1 - trim]
    pad = edge * max(x1 - x0, y1 - y0) + 25
    im = im.crop((max(0, int(x0 - pad)), max(0, int(y0 - pad)), min(im.width, int(x1 + pad)), min(im.height, int(y1 + pad))))
    if abs(angle) > 3:
        im = im.rotate(angle, expand=True, fillcolor="white", resample=Image.BICUBIC)
    im = ImageOps.contain(im, size, Image.LANCZOS)
    return key.split("/")[-1].split(".")[0], im


if __name__ == "__main__":
    listing, OCR, exclude, outdir, first, count = sys.argv[1:7]
    skip = {l.strip().lstrip("0") for l in open(exclude) if l.strip()}
    if "--skip" in sys.argv:
        skip |= {json.loads(l)["code"].lstrip("0") for l in open(sys.argv[sys.argv.index("--skip") + 1])}
    rows = [json.loads(l) for l in open(listing)]
    if "--codes" in sys.argv:
        want = [l.strip() for l in open(sys.argv[sys.argv.index("--codes") + 1])]
        by = {r[0]: r for r in rows}
        rows = [by[c] for c in want if c in by]
    rows = [r for r in rows if r[0].lstrip("0") not in skip][int(first):int(first) + int(count)]
    os.makedirs(outdir, exist_ok=True)
    dense = "--dense" in sys.argv
    cell, across, each = ((480, 600), 4, 12) if dense else ((640, 740), 3, 6)
    font = ImageFont.load_default(34)
    with ThreadPoolExecutor(16) as pool:
        got = [(r, p) for r, p in zip(rows, pool.map(lambda r: panel(r, cell, .2 if dense else .3), rows)) if p]
    index = {}
    for s in range(0, len(got), each):
        sheet = Image.new("RGB", ((cell[0] + 10) * across - 10, (cell[1] + 44) * (each // across)), "white")
        d = ImageDraw.Draw(sheet)
        for i, (r, (n, im)) in enumerate(got[s:s + each]):
            x, y = (i % across) * (cell[0] + 10), (i // across) * (cell[1] + 44)
            num = s + i
            d.text((x + 5, y + 2), f"#{num}", fill="red", font=font)
            sheet.paste(im, (x, y + 42))
            index[num] = [r[0], n, r[1]]
        sheet.save(f"{outdir}/s{s // each:03d}.jpg", quality=88)
    json.dump(index, open(f"{outdir}/sheets.json", "w"))
    print(len(rows), "products,", len(got), "with a readable-looking panel,", -(-len(got) // each), "sheets")
