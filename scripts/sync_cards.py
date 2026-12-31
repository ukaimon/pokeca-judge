#!/usr/bin/env python3
"""
data/cards_master.csv <-> data/cards.json 同期ツール
- Excel / Googleスプレッドシート互換 (UTF-8 BOM付きCSV)
- 既存カードの週次履歴 (history.weekly) と材料タグ (funda.tags) を保持
- 相場入力済みカードは週次スナップショットを自動追記（同一ISO週なら上書き）
- trend_30d_pct 空欄時は週次履歴から自動算出

使い方:
  python scripts/sync_cards.py              # CSV -> JSON 同期
  python scripts/sync_cards.py --export-csv # JSON -> CSV 書き出し
  python scripts/sync_cards.py --push       # CSV -> JSON 同期 + GitHubへ自動Push
"""

import argparse
import csv
import json
import os
import re
import subprocess
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CSV_PATH = ROOT / "data" / "cards_master.csv"
JSON_PATH = ROOT / "data" / "cards.json"

CSV_COLUMNS = [
    "id",
    "code",
    "name",
    "rarity",
    "set_name",
    "snkrdunk_url",
    "pokeinvest_id",
    "psa10",
    "psa9",
    "psa8",
    "default_buy_price",
    "vol_30d_total",
    "vol_30d_10",
    "vol_30d_9",
    "vol_30d_8",
    "avg_days_to_sell",
    "trend_30d_pct",
    "pop_total",
    "pop_10",
    "pop_growth_30d_pct",
    "price_updated_at",
    "funda_ip",
    "funda_prestige",
    "funda_catalyst",
    "funda_overseas",
    "funda_supply",
    "funda_headline",
    "funda_checked_at",
    "is_dummy",
]


def to_int(val, default=0):
    if val is None or str(val).strip() == "":
        return default
    try:
        return int(round(float(str(val).replace(",", "").strip())))
    except ValueError:
        return default


def to_float(val, default=None):
    if val is None or str(val).strip() == "":
        return default
    try:
        return float(str(val).replace(",", "").strip())
    except ValueError:
        return default


def to_bool(val):
    return str(val).strip().lower() in ("1", "true", "yes", "on")


def iso_week_key(date_str):
    try:
        d = date.fromisoformat(date_str)
        y, w, _ = d.isocalendar()
        return (y, w)
    except Exception:
        return None


def make_label(date_str):
    try:
        d = date.fromisoformat(date_str)
        return d.strftime("%y/%m/%d")
    except Exception:
        return date_str


def sanitize_id(code, name):
    base = re.sub(r"[^a-zA-Z0-9]+", "_", f"{code}_{name}").strip("_").lower()
    return base[:48] or f"card_{int(datetime.now().timestamp())}"


def load_existing_json():
    if not JSON_PATH.exists():
        return {"meta": {"updated_at": date.today().isoformat(), "schema_version": 1}, "cards": []}
    with JSON_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def export_json_to_csv():
    data = load_existing_json()
    cards = data.get("cards", [])
    CSV_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CSV_PATH.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        for c in cards:
            prices = c.get("prices") or {}
            vol = c.get("volume_30d") or {}
            pop = c.get("psa_pop") or {}
            funda = c.get("funda") or {}
            axes = funda.get("axes") or {}
            writer.writerow({
                "id": c.get("id", ""),
                "code": c.get("code", ""),
                "name": c.get("name", ""),
                "rarity": c.get("rarity", ""),
                "set_name": c.get("set_name", ""),
                "snkrdunk_url": c.get("snkrdunk_url", ""),
                "pokeinvest_id": c.get("pokeinvest_id", ""),
                "psa10": prices.get("psa10", 0),
                "psa9": prices.get("psa9", 0),
                "psa8": prices.get("psa8", 0),
                "default_buy_price": c.get("default_buy_price", 0),
                "vol_30d_total": vol.get("total", 0),
                "vol_30d_10": vol.get("psa10", 0) if vol.get("psa10") is not None else "",
                "vol_30d_9": vol.get("psa9", 0) if vol.get("psa9") is not None else "",
                "vol_30d_8": vol.get("psa8", 0) if vol.get("psa8") is not None else "",
                "avg_days_to_sell": c.get("avg_days_to_sell", 10),
                "trend_30d_pct": c.get("trend_30d_pct", ""),
                "pop_total": pop.get("total", 0),
                "pop_10": pop.get("psa10", 0),
                "pop_growth_30d_pct": pop.get("growth_30d_pct", 0),
                "price_updated_at": c.get("price_updated_at", ""),
                "funda_ip": (axes.get("ip_popularity") or {}).get("level", 1),
                "funda_prestige": (axes.get("card_prestige") or {}).get("level", 1),
                "funda_catalyst": (axes.get("catalyst") or {}).get("level", 1),
                "funda_overseas": (axes.get("overseas") or {}).get("level", 1),
                "funda_supply": (axes.get("supply_safety") or {}).get("level", 1),
                "funda_headline": funda.get("headline", ""),
                "funda_checked_at": funda.get("checked_at", ""),
                "is_dummy": "true" if c.get("is_dummy") else "false",
            })
    print(f"Exported {len(cards)} cards -> {CSV_PATH}")


def upsert_weekly_history(existing_weekly, updated_at, p10, p9, p8, vol_30d_total):
    weekly = list(existing_weekly or [])
    if p10 <= 0 or not updated_at:
        return weekly
    wk = iso_week_key(updated_at)
    if wk is None:
        return weekly
    est_weekly_vol = max(0, int(round(vol_30d_total / 4.3)))
    point = {
        "date": updated_at,
        "label": make_label(updated_at),
        "psa10": p10,
        "psa9": p9,
        "psa8": p8,
        "volume": est_weekly_vol,
    }
    if weekly and iso_week_key(weekly[-1].get("date", "")) == wk:
        # 既存週の最新ポイントと価格・販売数が全く同じなら既存値を維持
        prev = weekly[-1]
        if prev.get("psa10") == p10 and prev.get("psa9") == p9 and prev.get("psa8") == p8:
            return weekly
        weekly[-1] = {**prev, **point}
    else:
        replaced = False
        for i, item in enumerate(weekly):
            if iso_week_key(item.get("date", "")) == wk:
                weekly[i] = {**item, **point}
                replaced = True
                break
        if not replaced:
            weekly.append(point)
            weekly.sort(key=lambda x: x.get("date", ""))
    return weekly


def compute_trend_30d(weekly):
    if not weekly or len(weekly) < 2:
        return 0.0
    latest = weekly[-1].get("psa10", 0)
    idx_4w = max(0, len(weekly) - 5)
    base = weekly[idx_4w].get("psa10", 0)
    if base <= 0:
        return 0.0
    return round(((latest - base) / base) * 100.0, 1)


def sync_csv_to_json():
    if not CSV_PATH.exists():
        raise FileNotFoundError(f"{CSV_PATH} が見つかりません。先に --export-csv を実行してください。")

    existing_data = load_existing_json()
    existing_by_id = {c["id"]: c for c in existing_data.get("cards", []) if c.get("id")}

    today = date.today().isoformat()
    cards = []
    warnings = []
    seen_ids = set()

    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row_idx, row in enumerate(reader, start=2):
            name = (row.get("name") or "").strip()
            code = (row.get("code") or "").strip()
            if not name and not code:
                continue

            cid = (row.get("id") or "").strip() or sanitize_id(code, name)
            if cid in seen_ids:
                warnings.append(f"Row {row_idx}: 重複ID '{cid}' をスキップしました")
                continue
            seen_ids.add(cid)

            prev = existing_by_id.get(cid, {})
            p10 = max(0, to_int(row.get("psa10"), 0))
            p9 = max(0, to_int(row.get("psa9"), 0))
            p8 = max(0, to_int(row.get("psa8"), 0))
            if p10 > 0 and p9 > p10:
                warnings.append(f"Row {row_idx} ({name}): PSA9({p9}) > PSA10({p10}) になっています")

            buy_default = max(0, to_int(row.get("default_buy_price"), 0))
            if buy_default == 0 and p10 > 0:
                buy_default = int(round((p10 * 0.45) / 500.0) * 500)

            vol_total = max(0, to_int(row.get("vol_30d_total"), 0))
            v10 = to_int(row.get("vol_30d_10"), None)
            v9 = to_int(row.get("vol_30d_9"), None)
            v8 = to_int(row.get("vol_30d_8"), None)

            avg_days = max(1, to_int(row.get("avg_days_to_sell"), 10))
            updated_at = (row.get("price_updated_at") or "").strip() or prev.get("price_updated_at") or today

            prev_weekly = (prev.get("history") or {}).get("weekly") or []
            weekly = upsert_weekly_history(prev_weekly, updated_at, p10, p9, p8, vol_total)

            trend_val = to_float(row.get("trend_30d_pct"), None)
            if trend_val is None:
                trend_val = compute_trend_30d(weekly)

            prev_funda = prev.get("funda") or {}
            prev_axes = prev_funda.get("axes") or {}

            def axis_obj(key, csv_col):
                lv = max(0, min(3, to_int(row.get(csv_col), (prev_axes.get(key) or {}).get("level", 1))))
                old = prev_axes.get(key) or {}
                return {
                    "level": lv,
                    "confidence": old.get("confidence", "medium"),
                    "evidence": old.get("evidence", ""),
                    "source_url": old.get("source_url", None),
                }

            card_obj = {
                "id": cid,
                "code": code or "-",
                "name": name or cid,
                "rarity": (row.get("rarity") or "").strip() or "-",
                "set_name": (row.get("set_name") or "").strip() or "-",
                "snkrdunk_url": (row.get("snkrdunk_url") or "").strip(),
                "pokeinvest_id": (row.get("pokeinvest_id") or "").strip() or prev.get("pokeinvest_id", ""),
                "is_dummy": to_bool(row.get("is_dummy")),
                "default_buy_price": buy_default,
                "price_updated_at": updated_at,
                "sources": prev.get("sources") or {
                    "price": "sample_dummy" if to_bool(row.get("is_dummy")) else "manual_snkrdunk",
                    "psa_pop": "sample_dummy" if to_bool(row.get("is_dummy")) else "manual",
                },
                "prices": {"psa10": p10, "psa9": p9, "psa8": p8},
                "volume_30d": {"total": vol_total, "psa10": v10, "psa9": v9, "psa8": v8},
                "avg_days_to_sell": avg_days,
                "trend_30d_pct": trend_val,
                "psa_pop": {
                    "total": max(0, to_int(row.get("pop_total"), 0)),
                    "psa10": max(0, to_int(row.get("pop_10"), 0)),
                    "growth_30d_pct": to_float(row.get("pop_growth_30d_pct"), 0.0),
                },
                "history": {"weekly": weekly},
                "funda": {
                    "checked_at": (row.get("funda_checked_at") or "").strip() or prev_funda.get("checked_at") or today,
                    "axes": {
                        "ip_popularity": axis_obj("ip_popularity", "funda_ip"),
                        "card_prestige": axis_obj("card_prestige", "funda_prestige"),
                        "catalyst": axis_obj("catalyst", "funda_catalyst"),
                        "overseas": axis_obj("overseas", "funda_overseas"),
                        "supply_safety": axis_obj("supply_safety", "funda_supply"),
                    },
                    "tags": prev_funda.get("tags") or [],
                    "headline": (row.get("funda_headline") or "").strip(),
                    "manual_override": prev_funda.get("manual_override", None),
                },
            }
            cards.append(card_obj)

    out = {
        "meta": {
            "updated_at": today,
            "schema_version": 1,
            "card_count": len(cards),
            "note": "data/cards_master.csv から生成。相場更新時は管理画面またはCSV編集後に sync_cards.py を実行してください。",
        },
        "cards": cards,
    }
    with JSON_PATH.open("w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    return {"count": len(cards), "warnings": warnings}


def git_push(message=None):
    msg = message or f"Update cards data ({date.today().isoformat()})"
    subprocess.run(["git", "add", "data/cards.json", "data/cards_master.csv"], cwd=ROOT, check=True)
    status = subprocess.run(["git", "status", "--porcelain", "data/cards.json", "data/cards_master.csv"], cwd=ROOT, capture_output=True, text=True, check=True)
    if not status.stdout.strip():
        return "変更がないためプッシュをスキップしました。"
    subprocess.run(["git", "commit", "-m", msg], cwd=ROOT, check=True)
    subprocess.run(["git", "push", "origin", "main"], cwd=ROOT, check=True)
    return f"GitHubへ公開しました: {msg}"


def main():
    parser = argparse.ArgumentParser(description="cards_master.csv と cards.json の同期ツール")
    parser.add_argument("--export-csv", action="store_true", help="cards.json から cards_master.csv を書き出す")
    parser.add_argument("--push", action="store_true", help="同期後にGitHubへコミット＆プッシュする")
    args = parser.parse_args()

    if args.export_csv:
        export_json_to_csv()
        return

    res = sync_csv_to_json()
    print(f"Synced {res['count']} cards -> {JSON_PATH}")
    for w in res["warnings"]:
        print("WARNING:", w)
    if args.push:
        print(git_push())


if __name__ == "__main__":
    main()
