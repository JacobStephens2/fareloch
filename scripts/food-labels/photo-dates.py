"""Upload date of every photo of the US products, from the full Open Food Facts export (14 GB, streamed, not stored).

usage: photo-dates.py OUT.jsonl [URL]
Row: {"code", "dates": {image number: "YYYY-MM-DD"}}. A dropped connection is resumed where it stopped.
"""
import json, os, re, subprocess, sys, threading, time, urllib.request

URL = "https://openfoodfacts-ds.s3.eu-west-3.amazonaws.com/openfoodfacts-products.jsonl.gz"


def pump(url, sink):
    at, etag, fails = 0, None, 0
    while True:
        try:
            headers = {"Range": f"bytes={at}-"}
            if etag:
                headers["If-Match"] = etag
            with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=60) as r:
                etag = r.headers["ETag"]
                size = int(r.headers["Content-Range"].split("/")[1])
                while block := r.read(1 << 20):
                    sink.write(block)
                    at += len(block)
                    fails = 0
            if at >= size:
                break
        except BrokenPipeError:
            raise
        except Exception as error:
            fails += 1
            print("resuming at", at, repr(error)[:100], flush=True)
            if fails > 20:
                os._exit(1)
            time.sleep(min(60, 2 ** fails))
    print("downloaded", at, flush=True)
    sink.close()


if __name__ == "__main__":
    out = sys.argv[1]
    unzip = subprocess.Popen(["gzip", "-dc"], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
    pick = subprocess.Popen(["grep", "-aF", '"en:united-states"'], stdin=unzip.stdout, stdout=subprocess.PIPE, env={**os.environ, "LC_ALL": "C"})
    unzip.stdout.close()
    threading.Thread(target=pump, args=(sys.argv[2] if len(sys.argv) > 2 else URL, unzip.stdin), daemon=True).start()
    ident, decode, n = re.compile(rb'"_id":"(\d+)"'), json.JSONDecoder().raw_decode, 0
    with open(out + ".tmp", "w") as f:
        for line in pick.stdout:
            at, code = line.find(b'"images":{'), ident.search(line)
            if at < 0 or not code:
                continue
            try:
                images = decode(line[at + 9:].decode("utf8", "replace"))[0]
            except ValueError:
                continue
            dates = {}
            for number, image in images.get("uploaded", images).items():
                when = image.get("uploaded_t") if number.isdigit() and isinstance(image, dict) else None
                if when:
                    dates[number] = time.strftime("%Y-%m-%d", time.gmtime(int(when)))
            if dates:
                f.write(json.dumps({"code": code[1].decode(), "dates": dates}) + "\n")
                n += 1
                if n % 20000 == 0:
                    print(n, "products", flush=True)
    if unzip.wait() or pick.wait():
        sys.exit("the export did not unpack cleanly")
    os.replace(out + ".tmp", out)
    print(n, "products with dated photos")
