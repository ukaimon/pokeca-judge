#!/usr/bin/env python3
"""
ポケカ店頭判定アプリ PC用ローカルカード管理サーバー (127.0.0.1専用)
起動: python scripts/admin_server.py (または start_admin.bat をダブルクリック)
"""

import csv
import http.server
import json
import os
import sys
import urllib.parse
import webbrowser
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from import_catalog import import_sets, list_sets
from sync_cards import CSV_COLUMNS, CSV_PATH, ROOT, git_push, sanitize_id, sync_csv_to_json

PORT = 8787


def read_csv_rows():
    if not CSV_PATH.exists():
        return []
    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def write_csv_rows(rows):
    CSV_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CSV_PATH.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        for r in rows:
            writer.writerow({k: r.get(k, "") for k in CSV_COLUMNS})


class AdminHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/":
            self.send_response(302)
            self.send_header("Location", "/scripts/admin.html")
            self.end_headers()
            return
        if parsed.path == "/api/cards":
            try:
                rows = read_csv_rows()
                self.send_json(200, {"cards": rows, "count": len(rows)})
            except Exception as e:
                self.send_json(500, {"error": str(e)})
            return
        if parsed.path == "/api/catalog/sets":
            qs = urllib.parse.parse_qs(parsed.query)
            prefix = (qs.get("prefix") or [""])[0]
            try:
                sets = list_sets(prefix or None)
                self.send_json(200, {"sets": sets})
            except Exception as e:
                self.send_json(500, {"error": str(e)})
            return
        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        try:
            body = self.read_json_body()
        except Exception as e:
            self.send_json(400, {"error": f"JSON解析エラー: {e}"})
            return

        try:
            if parsed.path == "/api/cards/save":
                rows = read_csv_rows()
                card = body.get("card") or {}
                name = str(card.get("name") or "").strip()
                code = str(card.get("code") or "").strip()
                if not name:
                    self.send_json(400, {"error": "カード名は必須です"})
                    return
                cid = str(card.get("id") or "").strip() or sanitize_id(code, name)
                card["id"] = cid
                if not str(card.get("price_updated_at") or "").strip():
                    card["price_updated_at"] = date.today().isoformat()
                if not str(card.get("funda_checked_at") or "").strip():
                    card["funda_checked_at"] = date.today().isoformat()

                clean = {k: str(card.get(k, "") if card.get(k) is not None else "") for k in CSV_COLUMNS}
                idx = next((i for i, r in enumerate(rows) if r.get("id") == cid), None)
                if idx is not None:
                    rows[idx] = clean
                else:
                    rows.insert(0, clean)
                write_csv_rows(rows)
                sync_res = sync_csv_to_json()
                self.send_json(200, {"ok": True, "id": cid, "sync": sync_res})
                return

            if parsed.path == "/api/cards/delete":
                cid = str(body.get("id") or "").strip()
                rows = [r for r in read_csv_rows() if r.get("id") != cid]
                write_csv_rows(rows)
                sync_res = sync_csv_to_json()
                self.send_json(200, {"ok": True, "sync": sync_res})
                return

            if parsed.path == "/api/sync":
                sync_res = sync_csv_to_json()
                self.send_json(200, {"ok": True, "sync": sync_res})
                return

            if parsed.path == "/api/catalog/import":
                set_ids = body.get("sets") or []
                rarities = body.get("rarities") or ["SAR", "SR", "UR"]
                limit_per_set = int(body.get("limit_per_set") or 0)
                if isinstance(set_ids, str):
                    set_ids = [s.strip() for s in set_ids.split(",") if s.strip()]
                if isinstance(rarities, str):
                    rarities = [r.strip() for r in rarities.split(",") if r.strip()]
                res = import_sets(set_ids, rarities, limit_per_set=limit_per_set, do_sync=True)
                self.send_json(200, {"ok": True, **res})
                return

            if parsed.path == "/api/push":
                sync_res = sync_csv_to_json()
                msg = git_push(body.get("message"))
                self.send_json(200, {"ok": True, "message": msg, "sync": sync_res})
                return

            self.send_json(404, {"error": "Not found"})
        except Exception as e:
            self.send_json(500, {"error": str(e)})


def main():
    os.chdir(ROOT)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), AdminHandler)
    url = f"http://127.0.0.1:{PORT}/scripts/admin.html"
    print(f"カード管理画面を起動しました: {url}")
    print("終了するには Ctrl+C を押してください。")
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n終了します。")
    finally:
        srv.shutdown()


if __name__ == "__main__":
    main()
