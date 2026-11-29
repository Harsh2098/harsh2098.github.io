#!/usr/bin/env python3
"""
Upload untouched original travel JPEGs to Cloudflare R2 (zero external dependencies)
and wire their public download URLs + file sizes into travel/data/trips.json.

Config: Create a `.env.r2` file in the repo root (gitignored) with:
    R2_ACCOUNT_ID=your_cloudflare_account_id
    R2_BUCKET=your_bucket_name
    R2_ACCESS_KEY_ID=your_r2_access_key_id
    R2_SECRET_ACCESS_KEY=your_r2_secret_access_key
    R2_PUBLIC_BASE_URL=https://photos.harshmahajan.dev   # or https://pub-xxxx.r2.dev

Usage:
    python3 scripts/upload_r2_originals.py
    python3 scripts/upload_r2_originals.py --force          # re-upload existing keys
    python3 scripts/upload_r2_originals.py --reencode-avif  # also upgrade local 4K AVIFs to q=78
"""

import argparse
import datetime
import hashlib
import hmac
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
TRIPS_JSON = REPO_ROOT / "travel" / "data" / "trips.json"
ENV_FILE = REPO_ROOT / ".env.r2"

# Maps trips.json `src` path -> local untouched original file path
ORIGINAL_SOURCES = {
    # Australia
    "photos/twelve-apostles/12-apostles-1.avif": "~/Downloads/Travel Photos/Australia/12 Apostles 1.jpg",
    "photos/twelve-apostles/12-apostles-2.avif": "~/Downloads/Travel Photos/Australia/12 Apostles 2.jpg",
    "photos/twelve-apostles/12-apostles-3.avif": "~/Downloads/Travel Photos/Australia/12 Apostles 3.jpg",
    "photos/freycinet-tasmania/wineglass-bay-1.avif": "~/Downloads/Travel Photos/Australia/Wineglass Bay 1.jpg",
    "photos/freycinet-tasmania/cape-tourville-lighthouse-1.avif": "~/Downloads/Travel Photos/Australia/Cape Tourville Lighthouse 1.jpg",
    "photos/cradle-mountain/cradle-mountain-1.avif": "~/Downloads/Travel Photos/Australia/Cradle Mountain 1.jpg",
    "photos/cradle-mountain/cradle-mountain-2.avif": "~/Downloads/Travel Photos/Australia/Cradle Mountain 2.jpg",
    "photos/cradle-mountain/cradle-mountain-3.avif": "~/Downloads/Travel Photos/Australia/Cradle Mountain 3.jpg",
    "photos/cradle-mountain/cradle-mountain-4.avif": "~/Downloads/Travel Photos/Australia/Cradle Mountain 4.jpg",
    "photos/sydney-harbour/sydney-harbour-bridge-1.avif": "~/Downloads/Travel Photos/Australia/Sydney Harbour Bridge 1.jpg",
    # Singapore
    "photos/singapore/upper-peirce-reservoir.avif": "~/Downloads/Travel Photos/Singapore/Upper Pierce Reservior.jpg",
    "photos/singapore/raffles-marina-lighthouse.avif": "~/Downloads/Travel Photos/Singapore/Marina Lighthouse.jpg",
    "photos/singapore/macritchie-reservoir.avif": "~/Downloads/Travel Photos/Singapore/MacRitchie Reservior.jpg",
    "photos/singapore/marina-bay-skyline.avif": "~/Downloads/Photos-1-001/IMG_20200814_200415.jpg",
    "photos/singapore/jurong-lake-gardens.avif": "~/Downloads/Photos-1-001/PXL_20201227_111736530.jpg",
    "photos/singapore/labrador-park-jetty.avif": "~/Downloads/Photos-1-001/PXL_20220717_113521849-EFFECTS~2-EFFECTS.jpg",
    "photos/singapore/vivocity-skypark.avif": "~/Downloads/Photos-1-001/PXL_20221203_111328181-EFFECTS.jpg",
    "photos/singapore/tanjong-rhu-lookout-tower.avif": "~/Downloads/Photos-1-001/PXL_20230513_112515412~2.jpg",
    "photos/singapore/upper-peirce-reservoir-sunset.avif": "~/Downloads/Photos-1-001/PXL_20251011_095725733.jpg",
    # Maldives
    "photos/maldives/maldives-jetty-storm.avif": "~/Downloads/Photos-1-001/IMG_20230625_112223_209.jpg",
    "photos/maldives/maldives-sunset-long-exposure.avif": "~/Downloads/Photos-1-001/PXL_20230628_130154104.LONG_EXPOSURE-01.COVER.jpg",
    "photos/maldives/maldives-overwater-villas.avif": "~/Downloads/Photos-1-001/PXL_20230630_033242755.jpg",
    # South Korea
    "photos/jeju-south-korea/osulloc-tea-fields.avif": "~/Downloads/Photos-1-001/PXL_20240621_044912975.MP.jpg",
}


def load_env(path: Path):
    if not path.exists():
        return
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def format_size(num_bytes: int) -> str:
    mb = num_bytes / (1024 * 1024)
    if mb >= 1:
        return f"{mb:.1f} MB"
    return f"{num_bytes / 1024:.0f} KB"


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _sigv4_headers(
    method: str,
    host: str,
    canonical_uri: str,
    payload_hash: str,
    access_key: str,
    secret_key: str,
    extra_headers: dict | None = None,
) -> dict:
    now = datetime.datetime.now(datetime.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    date_stamp = now.strftime("%Y%m%d")
    region = "auto"
    service = "s3"

    headers = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if extra_headers:
        for k, v in extra_headers.items():
            headers[k.lower()] = v

    sorted_keys = sorted(headers.keys())
    canonical_headers = "".join(f"{k}:{headers[k].strip()}\n" for k in sorted_keys)
    signed_headers = ";".join(sorted_keys)

    canonical_request = "\n".join(
        [method, canonical_uri, "", canonical_headers, signed_headers, payload_hash]
    )
    credential_scope = f"{date_stamp}/{region}/{service}/aws4_request"
    string_to_sign = "\n".join(
        [
            "AWS4-HMAC-SHA256",
            amz_date,
            credential_scope,
            hashlib.sha256(canonical_request.encode("utf-8")).hexdigest(),
        ]
    )

    k_date = _sign(("AWS4" + secret_key).encode("utf-8"), date_stamp)
    k_region = _sign(k_date, region)
    k_service = _sign(k_region, service)
    k_signing = _sign(k_service, "aws4_request")
    signature = hmac.new(
        k_signing, string_to_sign.encode("utf-8"), hashlib.sha256
    ).hexdigest()

    out = {k: v for k, v in headers.items() if k != "host"}
    out["Authorization"] = (
        f"AWS4-HMAC-SHA256 Credential={access_key}/{credential_scope}, "
        f"SignedHeaders={signed_headers}, Signature={signature}"
    )
    return out


def r2_object_exists(host: str, bucket: str, key: str, access_key: str, secret_key: str) -> bool:
    uri = "/" + urllib.parse.quote(f"{bucket}/{key}", safe="/")
    empty_hash = hashlib.sha256(b"").hexdigest()
    headers = _sigv4_headers("HEAD", host, uri, empty_hash, access_key, secret_key)
    req = urllib.request.Request(f"https://{host}{uri}", method="HEAD", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=15):
            return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise


def r2_upload_file(
    host: str,
    bucket: str,
    key: str,
    local_path: Path,
    download_name: str,
    access_key: str,
    secret_key: str,
):
    data = local_path.read_bytes()
    payload_hash = hashlib.sha256(data).hexdigest()
    uri = "/" + urllib.parse.quote(f"{bucket}/{key}", safe="/")
    extra = {
        "content-type": "image/jpeg",
        "content-disposition": f'attachment; filename="{download_name}"',
        "cache-control": "public, max-age=31536000, immutable",
    }
    headers = _sigv4_headers("PUT", host, uri, payload_hash, access_key, secret_key, extra)
    headers["Content-Length"] = str(len(data))
    req = urllib.request.Request(f"https://{host}{uri}", data=data, method="PUT", headers=headers)
    with urllib.request.urlopen(req, timeout=120) as resp:
        if resp.status not in (200, 201, 204):
            raise RuntimeError(f"Upload failed with HTTP {resp.status}")


def reencode_avif(src: Path, dst_avif: Path, quality: int = 78):
    subprocess.run(
        [
            "sips",
            "-Z", "3840",
            "-s", "format", "avif",
            "-s", "formatOptions", str(quality),
            str(src),
            "--out", str(dst_avif),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def main():
    parser = argparse.ArgumentParser(description="Upload original travel photos to Cloudflare R2.")
    parser.add_argument("--force", action="store_true", help="Re-upload even if object already exists on R2")
    parser.add_argument("--reencode-avif", action="store_true", help="Also upgrade local 4K viewer AVIFs to q=78")
    parser.add_argument("--avif-quality", type=int, default=78)
    args = parser.parse_args()

    load_env(ENV_FILE)

    required = ["R2_ACCOUNT_ID", "R2_BUCKET", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_PUBLIC_BASE_URL"]
    missing_env = [k for k in required if not os.environ.get(k)]
    if missing_env:
        print(f"Missing R2 config in environment or {ENV_FILE.name}: {', '.join(missing_env)}", file=sys.stderr)
        sys.exit(1)

    account_id = os.environ["R2_ACCOUNT_ID"]
    bucket = os.environ["R2_BUCKET"]
    access_key = os.environ["R2_ACCESS_KEY_ID"]
    secret_key = os.environ["R2_SECRET_ACCESS_KEY"]
    public_base = os.environ["R2_PUBLIC_BASE_URL"].rstrip("/")
    host = f"{account_id}.r2.cloudflarestorage.com"

    trips = json.loads(TRIPS_JSON.read_text())
    uploaded = 0
    skipped = 0

    for loc in trips["locations"]:
        for photo in loc["photos"]:
            src_rel = photo["src"]
            local_raw = ORIGINAL_SOURCES.get(src_rel)
            if not local_raw:
                continue
            local_path = Path(os.path.expanduser(local_raw))
            if not local_path.exists():
                print(f"[WARN] Original not found locally: {local_path}")
                continue

            # e.g., photos/cradle-mountain/cradle-mountain-2.avif -> originals/cradle-mountain/cradle-mountain-2.jpg
            rel_no_photos = src_rel.removeprefix("photos/")
            key = "originals/" + str(Path(rel_no_photos).with_suffix(".jpg"))
            download_name = Path(key).name

            if args.reencode_avif:
                dst_avif = REPO_ROOT / "travel" / src_rel
                reencode_avif(local_path, dst_avif, quality=args.avif_quality)

            size_str = format_size(local_path.stat().st_size)
            if not args.force and r2_object_exists(host, bucket, key, access_key, secret_key):
                print(f"[SKIP] {key} ({size_str}) already on R2")
                skipped += 1
            else:
                print(f"[PUT ] {key} ({size_str}) ...", end=" ", flush=True)
                r2_upload_file(host, bucket, key, local_path, download_name, access_key, secret_key)
                print("OK")
                uploaded += 1

            photo["original"] = f"{public_base}/{key}"
            photo["originalSize"] = size_str

    TRIPS_JSON.write_text(json.dumps(trips, indent=2, ensure_ascii=False) + "\n")
    print("-" * 72)
    print(f"Done! Uploaded: {uploaded}, Skipped: {skipped}. Updated {TRIPS_JSON.relative_to(REPO_ROOT)}.")


if __name__ == "__main__":
    main()
