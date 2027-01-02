"""Turn notes typed while looking at contact sheets (make-sheets.py) into label readings.

usage: read-notes.py OUT.jsonl EXCLUDE.txt SHEETDIR=NOTES.txt...
SHEETDIR/sheets.json maps a panel number to [barcode, image number, scans].
Notes, one panel a line:  panel|s or h|weight|g or ml|household measure|kcal,carbs,protein,fat,fibre,sugar
"s" is per serving, "h" per 100 g/ml. An unreadable number is left empty, never guessed. Lines starting with # are skipped.
Confidence: .97; .9 if a main number is missing; .85 if calories and macros do not add up; .8 if the macros outweigh the serving.
A seventh field names what explains calories that do not add up (alcohol, sugar alcohol, allulose, acid, EU fibre): .95, and kept as "why".
"""
import json, os, sys

if __name__ == "__main__":
    target, exclude, *sets = sys.argv[1:]
    skip = {l.strip().lstrip("0") for l in open(exclude) if l.strip()}
    out, odd = {}, []
    for pair in sets:
        folder, notes = pair.split("=", 1)
        panels = json.load(open(os.path.join(folder, "sheets.json")))
        for line in open(notes):
            line = line.rstrip("\n")
            if not line.strip() or line.startswith("#"):
                continue
            f = line.split("|")
            why = f.pop() if len(f) == 7 else None
            v = [float(x) if x.strip() else None for x in f[5].split(",")] if len(f) == 6 else []
            if len(v) != 6 or f[0] not in panels or f[1] not in ("s", "h"):
                odd.append((notes, line, "format"))
                continue
            panel, basis, sv, su, sl, _ = f
            code, image = panels[panel][:2]
            if code.lstrip("0") in skip:
                odd.append((notes, line, "held out"))
                continue
            if basis == "h" and code in out:
                continue
            sv = float(sv) if sv.strip() else None
            conf = .97
            kcal, carbs, protein, fat, fibre, _ = v
            if None in v[:4]:
                conf = .9
            else:
                high = 4 * carbs + 4 * protein + 9 * fat
                low = high - 4 * (fibre or 0)
                pad = max(12, .13 * max(high, kcal)) if basis == "s" else max(8, .08 * max(high, kcal))
                if not low - pad <= kcal <= high + pad:
                    conf = .95 if why else .85
                    odd.append((notes, line, f"arithmetic {kcal} vs {low:.0f}-{high:.0f}"))
            if basis == "s" and sv and su == "g" and (carbs or 0) + (protein or 0) + (fat or 0) > sv * 1.05 + 1.5:
                conf = .8
                odd.append((notes, line, "heavier than serving"))
            o = {"code": code, "sv": sv, "su": su or None, "sl": sl or None, "serving": v, "per100": None, "by": "claude", "conf": conf, "img": image}
            if basis == "h":
                o.update(sv=100, su=su or "g", sl=None, per100=v, portion=sv)
            if why:
                o["why"] = why
            out[code] = o
    with open(target + ".tmp", "w") as f:
        f.writelines(json.dumps(o, ensure_ascii=False) + "\n" for o in out.values())
    os.replace(target + ".tmp", target)
    print(len(out), "readings,", sum(None not in o["serving"][:4] for o in out.values()), "with all four main numbers")
    for o in odd:
        print(*o, sep="  ")
