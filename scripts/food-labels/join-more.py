"""Put additional label readings into one file, with the upload date of the photo each was read from.

usage: join-more.py OUT.jsonl EXCLUDE.txt EYES.jsonl|- READINGS.jsonl... [--have READINGS.jsonl]... [--dates DATES.jsonl]...
Keeps readings of confidence .9 or more with all four main numbers, one line for each barcode and photo; the earlier file wins.
A reading by eye replaces every machine reading of that product. Barcodes with a reading in --have are left out, except in files
named after --newer (photos uploaded after the one already read). A weight its household measure cannot have is blanked.
"""
import json, os, re, sys

HEAVIEST = {"tsp": 18, "teaspoon": 18, "tbsp": 35, "tablespoon": 35, "fl oz": 45, "cup": 420}  # grams or ml of one


def norm(code):
    return (code.lstrip("0") or "0").zfill(13)


def count(text):
    """"1 1/2" -> 1.5"""
    total = 0
    for part in text.split():
        a, _, b = part.partition("/")
        total += float(a) / float(b or 1) if float(b or 1) else 0
    return total


def weight_fits(sl, sv):
    m = re.match(r"(?:about )?(\d+(?:\.\d+)?(?: \d/\d)?|\d/\d)\s*(tsp|teaspoon|tbsp|tablespoon|fl oz|cup)", (sl or "").lower().strip())
    return not (m and sv) or sv <= HEAVIEST[m[2]] * max(count(m[1]), .25) * 1.1


if __name__ == "__main__":
    target, exclude, eyes, *rest = sys.argv[1:]
    skip = {norm(line.strip()) for line in open(exclude) if line.strip()}
    have, when, files, kind = set(), {}, [], None
    for name in rest:
        if name.startswith("--"):
            kind = name
        elif kind == "--have":
            have |= {norm(o["code"]) for o in map(json.loads, open(name)) if o["conf"] >= .9 and None not in o["serving"][:4]}
        elif kind == "--dates":
            for o in map(json.loads, open(name)):
                when[norm(o["code"])] = {**o["dates"], **when.get(norm(o["code"]), {})}
        else:
            files.append((name, kind == "--newer"))
    out, seen, blanked = {}, set(), 0
    for name, newer in [(eyes, True)] * (eyes != "-") + files:
        for o in map(json.loads, open(name)):
            code, img = norm(o["code"]), str(o["img"])
            if code in skip or code in seen or (code, img) in out or (code in have and not newer and "svFrom" not in o):
                continue
            if name == eyes:
                seen.add(code)
            if o["conf"] < .9 or None in o["serving"][:4]:
                continue
            if o["by"] == "ocr" and o["sv"] and not o["per100"] and not weight_fits(o["sl"], o["sv"]):
                o["sv"] = o["su"] = None
                blanked += 1
            out[code, img] = {**o, "img": img, "date": when.get(code, {}).get(img)}
    with open(target + ".tmp", "w") as f:
        for o in out.values():
            f.write(json.dumps(o, ensure_ascii=False) + "\n")
    os.replace(target + ".tmp", target)
    print(f"{len(out)} readings of {len({c for c, _ in out})} products, {sum(o['by'] == 'claude' for o in out.values())} by eye,",
          f"{sum(bool(o['date']) for o in out.values())} with a date, {blanked} impossible weights blanked")
