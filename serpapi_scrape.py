#!/usr/bin/env python3
"""
serpapi_scrape.py - Ambil rating & ulasan Google Maps via SerpApi,
tulis reviews.json (struktur untuk website JLA Convection).
Dipanggil GitHub Actions (.github/workflows/scrape.yml) atau manual:
  SERPAPI_KEY=xxx python serpapi_scrape.py
"""
import os, sys, json, urllib.request, urllib.parse
from datetime import datetime, timezone

DATA_ID = os.environ.get("DATA_ID", "0x2e69ef349a817363:0x92ca2498dad37e2e")  # JLAKONVEKSI & GARMENT
API_KEY = os.environ.get("SERPAPI_KEY", "")
OUT = "reviews.json"
MAX_REVIEWS = 50


def serpapi(params):
    params = dict(params)
    params["api_key"] = API_KEY
    url = "https://serpapi.com/search.json?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=90) as r:
        return json.load(r)


def main():
    if not API_KEY:
        print("SERPAPI_KEY kosong - scrape dilewati tanpa error.")
        print("Isi dulu: Settings -> Secrets and variables -> Actions -> New repository secret (Name: SERPAPI_KEY)")
        sys.exit(0)

    # 1) Info tempat (nama, rating, alamat)
    place = {}
    try:
        d = serpapi({"engine": "google_maps", "type": "place", "data_id": DATA_ID, "hl": "id", "gl": "id"})
        if "error" in d:
            raise RuntimeError(d["error"])
        place = d.get("place_info") or d.get("place_results") or (d.get("local_results") or [{}])[0] or {}
    except Exception as e:
        print("Peringatan: panggilan google_maps (info tempat) gagal:", e)

    # 2) Daftar ulasan
    d2 = serpapi({"engine": "google_maps_reviews", "data_id": DATA_ID, "hl": "id"})
    if "error" in d2:
        print("SerpApi error:", d2["error"])
        sys.exit(1)
    pinfo = d2.get("place_info") or {}
    raw = d2.get("reviews") or []

    name = place.get("title") or pinfo.get("title") or "JLAKONVEKSI & GARMENT"
    address = place.get("address") or pinfo.get("address") or ""
    rating = place.get("rating") or pinfo.get("rating") or 0
    total = place.get("reviews") or pinfo.get("reviews") or pinfo.get("reviews_count") or len(raw)

    reviews = []
    for i, r in enumerate(raw[:MAX_REVIEWS], start=1):
        user = r.get("user") or {}
        badge = r.get("badge") or user.get("badge") or ""
        if isinstance(badge, list):
            badge = " - ".join(str(x) for x in badge if x)
        reviews.append({
            "name": user.get("name") or r.get("author") or "",
            "badge": badge.strip(),
            "rating": r.get("rating"),
            "comment": (r.get("snippet") or r.get("text") or r.get("comment") or "").strip(),
            "date": r.get("date") or r.get("iso_date") or "",
            "order": i,
        })

    rated = [r for r in reviews if r.get("rating")]
    pct = {str(k): 0 for k in range(1, 6)}
    for r in rated:
        pct[str(int(r["rating"]))] = pct.get(str(int(r["rating"])), 0) + 1
    if rated:
        for k in pct:
            pct[k] = round(pct[k] * 100 / len(rated))

    out = {
        "average": rating,
        "total": total,
        "pct": pct,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "place_name": name,
        "place_address": address,
        "source": "serpapi",
        "reviews": reviews,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"OK: {name} | average={rating} total={total} ulasan={len(reviews)} -> {OUT}")


main()
