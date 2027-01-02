"""Second look (parse_more.py) at every downloaded OCR file of the listed products.

usage: run-more.py LIST.jsonl OCRDIR EXCLUDE.txt OUT.jsonl [processes]
Writes one line a product with something found: {"code", "scans", "images": [[image number, reading], ...], "net": [[image number, amount, unit], ...], "whole": [[image number, "can"], ...]}.
"net" is the net contents printed on the pack, "whole" says that the label's serving is the whole can, bottle or bag.
Barcodes in EXCLUDE are skipped unread.
"""
import gzip, json, os, re, sys
from multiprocessing import Pool

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from parse_more import net_contents, parse_more, whole_package


def one(row):
    out, net, whole = [], [], []
    for key in row[-1]:
        parts = key.split("/")
        code = "".join(parts[1:-1])
        try:
            data = json.loads(gzip.open(f"{OCR}/{code[-2:]}/{code}_{parts[-1]}").read())
        except (OSError, EOFError, ValueError):
            continue
        n = parts[-1].split(".")[0]
        for response in data.get("responses", []):
            try:
                out += [[n, r] for r in parse_more(response)]
                text = (response.get("fullTextAnnotation") or {}).get("text") or ""
                net += [[n, *a] for a in net_contents(text)]
                word = whole_package(text)
                whole += [[n, word]] if word else []
            except Exception as error:
                out.append([n, {"rule": "crash " + repr(error)[:80]}])
    return json.dumps({"code": row[0], "scans": row[1], "images": out, "net": net, "whole": whole}) if out or whole else None


if __name__ == "__main__":
    listing, OCR, exclude, target = sys.argv[1:5]
    skip = {line.strip().lstrip("0") for line in open(exclude) if line.strip()}
    rows = [json.loads(line) for line in open(listing)]
    rows = [r for r in rows if r[0].lstrip("0") not in skip]
    with Pool(int(sys.argv[5]) if len(sys.argv) > 5 else 2) as pool, open(target + ".tmp", "w") as f:
        for line in pool.imap(one, rows, 200):
            if line:
                f.write(line + "\n")
    os.replace(target + ".tmp", target)
    print(len(rows), "products looked at")
