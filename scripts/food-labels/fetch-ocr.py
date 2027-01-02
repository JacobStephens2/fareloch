"""Download the OCR text files that Open Food Facts stores beside its product photos.

usage: fetch-ocr.py LIST.jsonl OUTDIR [connections]
LIST: one JSON array a line whose last item is the bucket keys ("data/…/1.json.gz").
Files already in OUTDIR are skipped, so a stopped run can be restarted.
"""
import json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

BASE = "https://openfoodfacts-images.s3.eu-west-3.amazonaws.com/"
CHUNK = 1500
WORKERS = 4


def local_path(outdir, key):
    parts = key.split("/")
    code = "".join(parts[1:-1])
    return f"{outdir}/{code[-2:]}/{code}_{parts[-1]}"


def run_chunk(items):
    config = "".join(f'url = "{BASE}{key}"\noutput = "{path}"\n' for key, path in items)
    subprocess.run(
        ["curl", "-Z", "--parallel-max", str(PER_WORKER), "-s", "-f", "--retry", "3", "--create-dirs", "-K", "-"],
        input=config.encode(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


if __name__ == "__main__":
    listing, outdir = sys.argv[1:3]
    PER_WORKER = max(1, int(sys.argv[3]) // WORKERS) if len(sys.argv) > 3 else 15
    todo = []
    for line in open(listing):
        for key in json.loads(line)[-1]:
            path = local_path(outdir, key)
            if not os.path.exists(path):
                todo.append((key, path))
    print(len(todo), "files to fetch", flush=True)
    chunks = [todo[i:i + CHUNK] for i in range(0, len(todo), CHUNK)]
    with ThreadPoolExecutor(WORKERS) as pool:
        for i, _ in enumerate(pool.map(run_chunk, chunks)):
            if i % 10 == 0:
                print("chunk", i, "of", len(chunks), flush=True)
