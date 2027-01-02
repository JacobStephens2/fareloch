"""Parse every downloaded OCR file of the listed products.

usage: run-parser.py LIST.jsonl OCRDIR EXCLUDE.txt OUT.jsonl [processes]
Writes one line a product: {"code", "scans", "images": [[image number, parse result], ...]}.
Barcodes in EXCLUDE (the held-out scoring sample) are skipped unread.
"""
import gzip, json, os, sys
from multiprocessing import Pool

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from parse_label import parse_per100, parse_response


def one(row):
    out = []
    for key in row[-1]:
        parts = key.split("/")
        code = "".join(parts[1:-1])
        path = f"{OCR}/{code[-2:]}/{code}_{parts[-1]}"
        try:
            data = json.loads(gzip.open(path).read())
        except (OSError, EOFError, ValueError):
            continue
        for response in data.get("responses", []):
            try:
                result = parse_response(response)
                if not result or "fail" in result or (result["foreign"] and not result["us"]):
                    result = parse_per100(response) or result
            except Exception as error:
                result = {"fail": "crash " + repr(error)[:80], "found": []}
            if result:
                out.append([parts[-1].split(".")[0], result])
    return json.dumps({"code": row[0], "scans": row[1], "images": out}) if out else None


if __name__ == "__main__":
    listing, OCR, exclude, target = sys.argv[1:5]
    skip = {line.strip().lstrip("0") for line in open(exclude) if line.strip()}
    rows = [json.loads(line) for line in open(listing)]
    rows = [r for r in rows if r[0].lstrip("0") not in skip]
    with Pool(int(sys.argv[5]) if len(sys.argv) > 5 else 3) as pool, open(target + ".tmp", "w") as f:
        for line in pool.imap(one, rows, 200):
            if line:
                f.write(line + "\n")
    os.replace(target + ".tmp", target)
    print(len(rows), "products looked at")
