"""List US products whose photos have OCR text in the Open Food Facts bucket, most scanned first.

usage: list-photos.py US.jsonl IMAGES.tsv KEYS.gz EXCLUDE.txt OUT.jsonl [--broken | --all]
US.jsonl    one product a line from the Open Food Facts export: code, unique_scans_n, "energy-kcal_100g", "carbohydrates_100g", ...
IMAGES.tsv  code, image_nutrition_url, image_url (same export)
KEYS.gz     the bucket's own listing: https://openfoodfacts-images.s3.eu-west-3.amazonaws.com/data/data_keys.gz
--broken    only products with missing or impossible numbers, with or without a nutrition photo
--all       (default) every product that has a nutrition photo
Row: [code, scans, has nutrition photo, has any photo, "ok" | "missing" | "bad", [bucket keys]]
"""
import collections, gzip, json, sys


def norm(code):
    return (code.lstrip("0") or "0").zfill(13)


def state(o):
    values = [o.get(k + "_100g") for k in ("energy-kcal", "carbohydrates", "proteins", "fat")]
    if None in values:
        return "missing"
    kcal, carbs, protein, fat = values
    fibre, polyols = min(o.get("fiber_100g", 0), carbs), min(o.get("polyols_100g", 0), carbs)
    high = 4 * carbs + 4 * protein + 9 * fat + 5.5 * o.get("alcohol_100g", 0)
    low = high - 4 * fibre - 4 * polyols
    gap = max(low - kcal, kcal - high, 0)
    impossible = carbs + protein + fat > 105 or max(carbs, protein, fat) > 100.5 or kcal > 902 or min(values) < 0
    return "bad" if impossible or (gap > 25 and gap > .2 * max(kcal, high)) else "ok"


if __name__ == "__main__":
    us, images, keys, exclude, target = sys.argv[1:6]
    broken_only = "--broken" in sys.argv
    skip = {norm(l.strip()) for l in open(exclude) if l.strip()}
    photo = {}
    for line in open(images, encoding="utf8", errors="replace"):
        f = line.rstrip("\n").split("\t")
        if len(f) == 3 and (f[1] or f[2]):
            photo[f[0]] = (int(bool(f[1])), int(bool(f[2])))
    rows, count = {}, collections.Counter()
    for line in open(us, "rb"):
        o = json.loads(line)
        code, scans, has = norm(o["code"]), float(o["unique_scans_n"] or 0), photo.get(o["code"], (0, 0))
        kind = state(o)
        count["all"] += 1; count["all scans"] += scans
        count[kind] += 1; count[kind + " scans"] += scans
        if has[0]:
            count["nutrition photo"] += 1; count["nutrition photo scans"] += scans
        if code in skip or (kind == "ok" if broken_only else not has[0]):
            continue
        if code not in rows or scans > rows[code][1]:
            rows[code] = [o["code"], scans, *has, kind]
    files = collections.defaultdict(list)
    for line in gzip.open(keys, "rt"):
        if line.endswith(".json.gz\n"):
            code = norm(line[5:-9].rsplit("/", 1)[0].replace("/", ""))
            if code in rows:
                files[code].append(line[:-1])
    out = sorted((rows[c] + [files[c]] for c in files), key=lambda r: (-r[1], -r[2]))
    with open(target, "w") as f:
        f.writelines(json.dumps(r) + "\n" for r in out)
    print(dict(count))
    print(len(out), "products with OCR,", sum(r[1] for r in out), "scans,", sum(len(r[5]) for r in out), "files")
