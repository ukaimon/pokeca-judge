#!/usr/bin/env python3
"""
PokeInvest 公式API (無料枠: 月500回) を使った自動相場更新バッチ。
- 環境変数 POKEINVEST_API_KEY を使用
- USD -> JPY 為替レートを自動取得して円換算
- 取得した pokeinvest_id を CSV に保存し、次回からは検索コール不要（1枚1コール）に節約
- data/cards_master.csv & data/cards.json（週次履歴含む）を更新

使い方:
  set POKEINVEST_API_KEY=your_key
  python scripts/update_prices.py --limit 30 --only-unpriced
  python scripts/update_prices.py --limit 50 --push
"""

import argparse
import csv
import json
import os
import re
import time
import urllib.parse
import urllib.request
from datetime import date

from sync_cards import CSV_COLUMNS, CSV_PATH, git_push, sync_csv_to_json

POKEINVEST_BASE = "https://www.pokeinvest.io"
FX_URL = "https://open.er-api.com/v6/latest/USD"

JP_SET_NAMES = {
    "SV2A": "Japanese 151",
    "SV8A": "Japanese Terastal Festival",
    "SV4A": "Japanese Shiny Treasure",
    "SV2D": "Japanese Clay Burst",
    "SV3": "Japanese Ruler of the Black Flame",
    "SV8": "Japanese Super Electric Breaker",
    "SV9": "Japanese Battle Partners",
    "SV9A": "Japanese Heat Wave Arena",
    "SV10": "Japanese Glory of Team Rocket",
    "SV1V": "Japanese Violet ex",
    "SV1S": "Japanese Scarlet ex",
    "SV5A": "Japanese Crimson Haze",
    "SV7A": "Japanese Paradise Dragona",
    "S12A": "Japanese VSTAR Universe",
    "S11": "Japanese Lost Abyss",
    "S6A": "Japanese Eevee Heroes",
    "SV-P": "Japanese Promo",
}


def fetch_json(url, api_key=None, timeout=15):
    headers = {"Accept": "application/json", "User-Agent": "pokeca-judge-updater/1.0"}
    if api_key:
        headers["X-API-Key"] = api_key
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def get_usd_jpy():
    try:
        data = fetch_json(FX_URL)
        rate = float((data.get("rates") or {}).get("JPY", 155.0))
        if 50 < rate < 300:
            return rate
    except Exception:
        pass
    return 155.0


def parse_code(code):
    parts = str(code or "").strip().split()
    set_id = (parts[0] if parts else "").upper()
    rest = " ".join(parts[1:])
    m = re.match(r"^0*(\d+)", rest)
    num = m.group(1) if m else rest
    return set_id, num


def round_yen(usd, fx, factor=1.0):
    if not usd or usd <= 0:
        return 0
    return int(round((usd * fx * factor) / 100.0) * 100)


def main():
    parser = argparse.ArgumentParser(description="PokeInvest 公式API 相場自動更新")
    parser.add_argument("--limit", type=int, default=30, help="1回あたりに更新する最大カード数（無料枠節約用）")
    parser.add_argument("--only-unpriced", action="store_true", help="相場未入力(psa10=0)のカードだけ優先更新")
    parser.add_argument("--factor", type=float, default=1.0, help="国内相場補正係数（例: 0.92）")
    parser.add_argument("--delay", type=float, default=0.5, help="APIコール間の待機秒数")
    parser.add_argument("--push", action="store_true", help="更新後にGitHubへ自動Push")
    args = parser.parse_args()

    api_key = os.environ.get("POKEINVEST_API_KEY", "").strip()
    if not api_key:
        print("注意: 環境変数 POKEINVEST_API_KEY が未設定です（匿名枠: 1日10コール制限）。")

    if not CSV_PATH.exists():
        raise FileNotFoundError(f"{CSV_PATH} が見つかりません。")

    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))

    fx = get_usd_jpy()
    print(f"USD/JPY レート: {fx:.2f}円 (補正係数: {args.factor})")

    # 更新優先度: 相場未入力 or 更新日が古い順
    candidates = []
    for idx, r in enumerate(rows):
        p10 = int(round(float(r.get("psa10") or 0)))
        if args.only_unpriced and p10 > 0:
            continue
        candidates.append((0 if p10 == 0 else 1, r.get("price_updated_at") or "", idx))
    candidates.sort()

    updated = 0
    today = date.today().isoformat()

    for _, _, idx in candidates[: args.limit]:
        r = rows[idx]
        code = r.get("code", "")
        pi_id = (r.get("pokeinvest_id") or "").strip()
        search_card = None

        try:
            if not pi_id:
                set_id, num = parse_code(code)
                q = f"{JP_SET_NAMES.get(set_id, f'Japanese {set_id}')} {num}".strip()
                sres = fetch_json(f"{POKEINVEST_BASE}/api/search?q={urllib.parse.quote(q)}", api_key)
                cards = sres.get("cards") or []
                jp = [c for c in cards if "japanese" in str(c.get("set", "")).lower()] or cards
                exact = next((c for c in jp if str(c.get("number", "")).lstrip("0") == str(num)), None)
                search_card = exact or (jp[0] if jp else None)
                if not search_card or not search_card.get("id"):
                    print(f"SKIP (未発見): {r.get('name')} ({code})")
                    continue
                pi_id = search_card["id"]
                r["pokeinvest_id"] = pi_id
                time.sleep(args.delay)

            pres = fetch_json(f"{POKEINVEST_BASE}/api/prices/{urllib.parse.quote(pi_id)}", api_key)
            graded = pres.get("graded") or []
            g10 = next((x for x in graded if str(x.get("grader", "")).upper() == "PSA" and str(x.get("grade")) == "10"), None)
            g9 = next((x for x in graded if str(x.get("grader", "")).upper() == "PSA" and str(x.get("grade")) == "9"), None)
            g8 = next((x for x in graded if str(x.get("grader", "")).upper() == "PSA" and str(x.get("grade")) == "8"), None)

            p10_usd = float((g10 or {}).get("median_usd") or (search_card or {}).get("psa_10_usd") or 0)
            p9_usd = float((g9 or {}).get("median_usd") or 0)
            p8_usd = float((g8 or {}).get("median_usd") or 0)

            p10 = round_yen(p10_usd, fx, args.factor)
            if p10 <= 0:
                print(f"SKIP (PSA10価格なし): {r.get('name')} ({code})")
                continue
            p9 = round_yen(p9_usd, fx, args.factor) if p9_usd > 0 else round_yen(p10_usd * 0.45, fx, args.factor)
            p8 = round_yen(p8_usd, fx, args.factor) if p8_usd > 0 else int(round((p9 * 0.72) / 100.0) * 100)

            s10 = int((g10 or {}).get("sales") or 0)
            s9 = int((g9 or {}).get("sales") or 0)
            s8 = int((g8 or {}).get("sales") or 0)
            vol_total = s10 + s9 + s8

            r["psa10"] = str(p10)
            r["psa9"] = str(p9)
            r["psa8"] = str(p8)
            r["vol_30d_total"] = str(vol_total)
            r["vol_30d_10"] = str(s10)
            r["vol_30d_9"] = str(s9)
            r["vol_30d_8"] = str(s8)
            r["avg_days_to_sell"] = str(max(3, min(30, round(30 / vol_total))) if vol_total > 0 else 15)
            chg = (g10 or {}).get("change_vs_previous_window")
            if isinstance(chg, (int, float)):
                r["trend_30d_pct"] = str(round(chg * 100.0, 1))
            if search_card and search_card.get("psa_population"):
                r["pop_total"] = str(int(search_card["psa_population"]))
            r["price_updated_at"] = today
            r["is_dummy"] = "false"

            updated += 1
            print(f"OK [{updated}/{args.limit}] {r.get('name')} ({code}) -> PSA10: {p10:,}円 / PSA9: {p9:,}円 / 30日:{vol_total}件")
            time.sleep(args.delay)
        except Exception as e:
            print(f"ERR {r.get('name')} ({code}): {e}")
            if "429" in str(e) or "rate" in str(e).lower():
                print("レート制限に達したため中断します。")
                break

    if updated > 0:
        with CSV_PATH.open("w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
            w.writeheader()
            for r in rows:
                w.writerow({k: r.get(k, "") for k in CSV_COLUMNS})
        sync_res = sync_csv_to_json()
        print(f"同期完了: {updated}枚更新（全{sync_res['count']}枚）")
        if args.push:
            print(git_push(f"Auto-update {updated} card prices via PokeInvest API ({today})"))
    else:
        print("更新されたカードはありませんでした。")


if __name__ == "__main__":
    main()
