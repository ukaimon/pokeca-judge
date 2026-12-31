#!/usr/bin/env python3
"""
TCGdex 無料公開API (日本語) からポケカのカード基本情報（型番・カード名・レアリティ・収録弾）を
data/cards_master.csv へ一括取り込みするスクリプト。
※価格の自動取得は行いません（既存登録カードや相場は一切上書きしません）。

使い方:
  python scripts/import_catalog.py --list-sets
  python scripts/import_catalog.py --sets SV2a,SV8a --rarities SAR,SR,UR
"""

import argparse
import concurrent.futures
import csv
import json
import re
import urllib.parse
import urllib.request
from datetime import date

from sync_cards import CSV_COLUMNS, CSV_PATH, sync_csv_to_json

BASE_URL = "https://api.tcgdex.net/v2/ja"

RARITY_MAP = {
    "special illustration rare": "SAR",
    "special art rare": "SAR",
    "sar": "SAR",
    "ultra rare": "SR",
    "super rare": "SR",
    "sr": "SR",
    "mega hyper rare": "UR",
    "hyper rare": "UR",
    "secret rare": "UR",
    "ur": "UR",
    "illustration rare": "AR",
    "art rare": "AR",
    "ar": "AR",
    "shiny ultra rare": "SSR",
    "ssr": "SSR",
    "shiny rare": "S",
    "promo": "PROMO",
    "プロモ": "PROMO",
}

SECRET_RARITIES = {"SAR", "SR", "UR", "AR", "SSR", "HR"}


def normalize_rarity(raw_rarity, set_id=""):
    raw = str(raw_rarity or "").strip()
    mapped = RARITY_MAP.get(raw.lower())
    if mapped:
        return mapped
    if set_id.upper().endswith("-P"):
        return "PROMO"
    return raw or "-"


def fetch_json(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": "pokeca-judge-catalog/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def list_sets(prefix=None):
    sets = fetch_json(f"{BASE_URL}/sets")
    if prefix:
        p = prefix.lower()
        sets = [s for s in sets if str(s.get("id", "")).lower().startswith(p)]
    return sets


def fetch_card_detail(card_id):
    try:
        return fetch_json(f"{BASE_URL}/cards/{urllib.parse.quote(card_id, safe='')}")
    except Exception:
        return None


def make_card_id(set_id, local_id, official_total):
    s = re.sub(r"[^a-zA-Z0-9]+", "_", str(set_id)).lower()
    l = re.sub(r"[^a-zA-Z0-9]+", "_", str(local_id)).lower()
    t = re.sub(r"[^a-zA-Z0-9]+", "_", str(official_total)).lower()
    return f"{s}_{l}_{t}".strip("_")


def import_sets(set_ids, rarities, max_workers=10, do_sync=True, limit_per_set=0):
    rarity_set = {r.strip().upper() for r in rarities if r.strip()}
    existing_rows = []
    existing_ids = set()
    existing_codes = set()

    if CSV_PATH.exists():
        with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            for r in reader:
                existing_rows.append(r)
                if r.get("id"):
                    existing_ids.add(r["id"].strip().lower())
                if r.get("code"):
                    existing_codes.add(re.sub(r"\s+", "", r["code"]).lower())

    today = date.today().isoformat()
    added = []
    errors = []

    for set_id in set_ids:
        sid = set_id.strip()
        if not sid:
            continue
        try:
            set_data = fetch_json(f"{BASE_URL}/sets/{urllib.parse.quote(sid, safe='')}")
        except Exception as e:
            errors.append(f"パック '{sid}' の取得に失敗: {e}")
            continue

        canonical_sid = str(set_data.get("id") or sid)
        set_name = set_data.get("name") or canonical_sid
        card_count = set_data.get("cardCount") or {}
        official_count = card_count.get("official") or 0
        card_stubs = set_data.get("cards") or []

        # 高レアのみ指定かつ通常パックの場合は official_count 超の番号だけを対象にして高速化
        only_secrets = bool(rarity_set) and rarity_set.issubset(SECRET_RARITIES)
        is_promo_set = canonical_sid.upper().endswith("-P")

        filtered_stubs = []
        for c in card_stubs:
            if not c.get("id"):
                continue
            if only_secrets and not is_promo_set and official_count > 0:
                lid_str = str(c.get("localId") or "")
                if lid_str.isdigit() and int(lid_str) <= int(official_count):
                    continue
            filtered_stubs.append(c)

        if limit_per_set > 0:
            filtered_stubs = filtered_stubs[:limit_per_set]

        detail_ids = [c["id"] for c in filtered_stubs]
        with concurrent.futures.ThreadPoolExecutor(max_workers=max_workers) as ex:
            details = list(ex.map(fetch_card_detail, detail_ids))

        for d in details:
            if not d:
                continue
            rarity = normalize_rarity(d.get("rarity"), canonical_sid)
            if rarity_set and rarity.upper() not in rarity_set:
                continue

            local_id = str(d.get("localId") or "").strip()
            code = (
                f"{canonical_sid} {local_id}/{official_count}"
                if official_count and not is_promo_set
                else f"{canonical_sid} {local_id}"
            )
            cid = make_card_id(canonical_sid, local_id, official_count if not is_promo_set else "p")
            norm_code = re.sub(r"\s+", "", code).lower()
            if cid in existing_ids or norm_code in existing_codes:
                continue

            name = str(d.get("name") or "").strip()
            query_code = f"{local_id}/{official_count}" if official_count and not is_promo_set else code
            kw = urllib.parse.quote(f"{name} {query_code}".strip())
            row = {
                "id": cid,
                "code": code,
                "name": name,
                "rarity": rarity,
                "set_name": set_name,
                "snkrdunk_url": f"https://snkrdunk.com/search?keywords={kw}",
                "psa10": 0,
                "psa9": 0,
                "psa8": 0,
                "default_buy_price": 0,
                "vol_30d_total": 0,
                "vol_30d_10": "",
                "vol_30d_9": "",
                "vol_30d_8": "",
                "avg_days_to_sell": 10,
                "trend_30d_pct": "",
                "pop_total": 0,
                "pop_10": 0,
                "pop_growth_30d_pct": 0,
                "price_updated_at": today,
                "funda_ip": 1,
                "funda_prestige": 2 if rarity == "SAR" else 1,
                "funda_catalyst": 1,
                "funda_overseas": 1,
                "funda_supply": 1,
                "funda_headline": f"{set_name}（相場未入力）",
                "funda_checked_at": today,
                "is_dummy": "false",
            }
            existing_rows.append(row)
            existing_ids.add(cid)
            existing_codes.add(norm_code)
            added.append({"id": cid, "code": code, "name": name, "rarity": rarity, "set_name": set_name})

    if added:
        CSV_PATH.parent.mkdir(parents=True, exist_ok=True)
        with CSV_PATH.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
            writer.writeheader()
            writer.writerows(existing_rows)
        if do_sync:
            sync_csv_to_json()

    return {
        "added_count": len(added),
        "added": added[:30],
        "total_cards": len(existing_rows),
        "errors": errors,
    }


def main():
    parser = argparse.ArgumentParser(description="TCGdex 日本語カタログ一括取込ツール")
    parser.add_argument("--list-sets", action="store_true", help="利用可能な日本語パックID一覧を表示")
    parser.add_argument("--prefix", default="sv", help="--list-sets のID先頭フィルタ（例: sv, s, sm / 空で全件）")
    parser.add_argument("--sets", default="", help="取り込むパックIDをカンマ区切りで指定（例: SV2a,SV8a）")
    parser.add_argument("--rarities", default="SAR,SR,UR", help="取り込むレアリティ（例: SAR,SR,UR,AR,SSR,PROMO）")
    parser.add_argument("--limit", type=int, default=0, help="1パックあたりの最大取得件数（0=無制限）")
    args = parser.parse_args()

    if args.list_sets:
        sets = list_sets(args.prefix or None)
        for s in sets:
            cnt = (s.get("cardCount") or {}).get("total", "?")
            print(f"{s.get('id', ''):12s} | {s.get('name', '')} ({cnt}枚)")
        print(f"合計: {len(sets)} パック")
        return

    set_ids = [s.strip() for s in args.sets.split(",") if s.strip()]
    if not set_ids:
        parser.error("--sets でパックIDを指定してください（例: --sets SV2a）")

    rarities = [r.strip() for r in args.rarities.split(",") if r.strip()]
    res = import_sets(set_ids, rarities, limit_per_set=args.limit)
    print(f"新規追加: {res['added_count']}枚（総登録数: {res['total_cards']}枚）")
    for err in res["errors"]:
        print("ERROR:", err)


if __name__ == "__main__":
    main()
