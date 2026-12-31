"""Merge label readings into one file: confidence .9 or more, one line a product, with the photo's upload date.

usage: merge-readings.py OUT.jsonl EXCLUDE.txt DATES.jsonl EYES.jsonl READINGS.jsonl...
READINGS come from make-readings.py, EYES from read-notes.py, DATES from photo-dates.py. An eye reading always replaces an OCR one,
and a doubtful eye reading (under .9) removes the product. Otherwise the higher confidence wins, then the earlier file.
Adds "date": "YYYY-MM-DD", the day the photo that was read was uploaded, or null.
"""
import json, os, sys


def norm(code):
    return (code.lstrip("0") or "0").zfill(13)


if __name__ == "__main__":
    target, exclude, dates, eyes, *readings = sys.argv[1:]
    skip = {norm(l.strip()) for l in open(exclude) if l.strip()}
    out = {}
    for name in readings:
        for line in open(name):
            o = json.loads(line)
            code = norm(o["code"])
            if o["conf"] >= .9 and code not in skip and (code not in out or o["conf"] > out[code]["conf"]):
                out[code] = o
    for line in open(eyes):
        o = json.loads(line)
        out[norm(o["code"])] = o
    out = {c: o for c, o in out.items() if o["conf"] >= .9 and c not in skip}
    when = {}
    for line in open(dates):
        o = json.loads(line)
        code = norm(o["code"])
        if code in out and code not in when:
            when[code] = o["dates"].get(str(out[code]["img"]))
    with open(target + ".tmp", "w") as f:
        for code, o in out.items():
            f.write(json.dumps({**o, "date": when.get(code)}, ensure_ascii=False) + "\n")
    os.replace(target + ".tmp", target)
    print(len(out), "readings,", sum(o["by"] == "claude" for o in out.values()), "by eye,", sum(bool(d) for d in when.values()), "with a date")
