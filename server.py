#!/usr/bin/env python3
"""Lightweight EV charging log backend: static PWA + JSON API + SQLite."""
import csv
import io
import json
import math
import os
import re
import sqlite3
import tempfile
import threading
import time
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
SEED_FILE = os.path.join(BASE_DIR, "seed.json")
DATA_DIR = os.environ.get("DATA_DIR", "/data")
DB_PATH = os.path.join(DATA_DIR, "ev_charging.db")
PORT = int(os.environ.get("PORT", "8000"))

DB_LOCK = threading.Lock()

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".db": "application/octet-stream",
}

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    os.makedirs(DATA_DIR, exist_ok=True)
    with DB_LOCK:
        conn = get_db()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    date TEXT NOT NULL,
                    meter_before REAL NOT NULL,
                    meter_after REAL,
                    pct_before REAL NOT NULL,
                    pct_after REAL,
                    note TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date, id);
                """
            )
            seeded = conn.execute("SELECT value FROM settings WHERE key='seeded'").fetchone()
            cap_row = conn.execute("SELECT value FROM settings WHERE key='capacity'").fetchone()
            if not seeded and os.path.exists(SEED_FILE):
                with open(SEED_FILE, "r", encoding="utf-8") as fh:
                    seed = json.load(fh)
                if not cap_row:
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES('capacity', ?)",
                        (str(seed.get("capacity", 68.8)),),
                    )
                count = conn.execute("SELECT COUNT(*) AS n FROM sessions").fetchone()["n"]
                if count == 0:
                    ts = now_iso()
                    for s in seed.get("sessions", []):
                        conn.execute(
                            """INSERT INTO sessions
                               (date, meter_before, meter_after, pct_before, pct_after, note, created_at, updated_at)
                               VALUES (?,?,?,?,?,?,?,?)""",
                            (
                                s["date"], s["meter_before"], s.get("meter_after"),
                                s["pct_before"], s.get("pct_after"), s.get("note", ""), ts, ts,
                            ),
                        )
                conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('seeded', '1')")
            if not cap_row:
                conn.execute(
                    "INSERT OR REPLACE INTO settings(key, value) VALUES('capacity', '68.8')"
                )
            conn.commit()
        finally:
            conn.close()


def get_capacity(conn):
    row = conn.execute("SELECT value FROM settings WHERE key='capacity'").fetchone()
    try:
        return float(row["value"]) if row else 68.8
    except Exception:
        return 68.8


def row_to_dict(row):
    return {
        "id": row["id"],
        "date": row["date"],
        "meter_before": row["meter_before"],
        "meter_after": row["meter_after"],
        "pct_before": row["pct_before"],
        "pct_after": row["pct_after"],
        "note": row["note"] or "",
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def state_payload(conn):
    cap = get_capacity(conn)
    rows = conn.execute("SELECT * FROM sessions ORDER BY date ASC, id ASC").fetchall()
    return {"capacity": cap, "sessions": [row_to_dict(r) for r in rows]}


def fetch_session(conn, sid):
    row = conn.execute("SELECT * FROM sessions WHERE id=?", (sid,)).fetchone()
    return row_to_dict(row) if row else None


def parse_num(value, name, required=False, minimum=None, maximum=None):
    if value is None or value == "":
        if required:
            raise ValueError(f"Поле «{name}» обязательно")
        return None
    if isinstance(value, bool):
        raise ValueError(f"Поле «{name}» должно быть числом")
    try:
        num = float(str(value).replace(",", "."))
    except Exception:
        raise ValueError(f"Поле «{name}» должно быть числом")
    if not math.isfinite(num):
        raise ValueError(f"Поле «{name}» должно быть числом")
    if minimum is not None and num < minimum:
        raise ValueError(f"Поле «{name}» не может быть меньше {minimum}")
    if maximum is not None and num > maximum:
        raise ValueError(f"Поле «{name}» не может быть больше {maximum}")
    return num


def parse_session(data):
    if not isinstance(data, dict):
        raise ValueError("Некорректные данные")
    date_val = str(data.get("date", "")).strip()
    if not DATE_RE.match(date_val):
        raise ValueError("Укажите дату в формате ГГГГ-ММ-ДД")
    try:
        datetime.strptime(date_val, "%Y-%m-%d")
    except ValueError:
        raise ValueError("Некорректная дата")
    meter_before = parse_num(data.get("meter_before"), "Счётчик до", required=True, minimum=0)
    meter_after = parse_num(data.get("meter_after"), "Счётчик после", minimum=0)
    pct_before = parse_num(data.get("pct_before"), "Заряд до", required=True, minimum=0, maximum=100)
    pct_after = parse_num(data.get("pct_after"), "Заряд после", minimum=0, maximum=100)
    note = str(data.get("note") or "").strip()[:300]
    return {
        "date": date_val,
        "meter_before": meter_before,
        "meter_after": meter_after,
        "pct_before": pct_before,
        "pct_after": pct_after,
        "note": note,
    }


def calc_session(s, cap):
    mb, ma, pb, pa = s.get("meter_before"), s.get("meter_after"), s.get("pct_before"), s.get("pct_after")
    complete = all(v is not None for v in (mb, ma, pb, pa))
    out = {"complete": complete, "meter": None, "d_pct": None, "battery": None, "loss": None, "loss_pct": None}
    if mb is not None and ma is not None:
        out["meter"] = ma - mb
    if pb is not None and pa is not None:
        out["d_pct"] = pa - pb
        out["battery"] = cap * out["d_pct"] / 100.0
    if out["meter"] is not None and out["battery"] is not None:
        out["loss"] = out["meter"] - out["battery"]
        if out["meter"] > 0:
            out["loss_pct"] = out["loss"] / out["meter"] * 100.0
    return out


def num_ru(n, digits=2):
    if n is None:
        return ""
    return f"{n:.{digits}f}".replace(".", ",")


def make_csv(payload):
    cap = payload["capacity"]
    buf = io.StringIO()
    w = csv.writer(buf, delimiter=";", lineterminator="\r\n")
    w.writerow([
        "Дата", "Счётчик до, кВт·ч", "Счётчик после, кВт·ч", "Расход по счётчику, кВт·ч",
        "Заряд до, %", "Заряд после, %", "Добавлено, %", "В батарею, кВт·ч",
        "Потери, кВт·ч", "Потери, %", "Заметка",
    ])
    for s in payload["sessions"]:
        c = calc_session(s, cap)
        try:
            d = datetime.strptime(s["date"], "%Y-%m-%d").strftime("%d.%m.%Y")
        except Exception:
            d = s.get("date", "")
        w.writerow([
            d,
            num_ru(s.get("meter_before"), 2),
            num_ru(s.get("meter_after"), 2),
            num_ru(c["meter"], 2),
            num_ru(s.get("pct_before"), 1),
            num_ru(s.get("pct_after"), 1),
            num_ru(c["d_pct"], 1),
            num_ru(c["battery"], 2),
            num_ru(c["loss"], 2),
            num_ru(c["loss_pct"], 1),
            s.get("note", ""),
        ])
    return ("\ufeff" + buf.getvalue()).encode("utf-8")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "EVCharging/1.0"

    def log_message(self, fmt, *args):
        if os.environ.get("QUIET_LOGS") == "1":
            return
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)

    # ---------- helpers ----------
    def send_bytes(self, status, body, content_type, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "same-origin")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        if headers:
            for k, v in headers.items():
                self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_bytes(status, body, "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def send_error_json(self, status, message):
        self.send_json(status, {"error": message})

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length > 2 * 1024 * 1024:
            raise ValueError("Слишком большой запрос")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            raise ValueError("Некорректный JSON")

    # ---------- dispatch ----------
    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method):
        try:
            parsed = urlparse(self.path)
            path = unquote(parsed.path)
            if path.startswith("/api/"):
                self.handle_api(method, path)
            elif method == "GET":
                self.handle_static(path)
            else:
                self.send_error_json(405, "Метод не поддерживается")
        except ValueError as exc:
            self.send_error_json(400, str(exc))
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            print("ERROR:", repr(exc), flush=True)
            try:
                self.send_error_json(500, "Внутренняя ошибка сервера")
            except Exception:
                pass

    # ---------- API ----------
    def handle_api(self, method, path):
        if path == "/api/health" and method == "GET":
            return self.send_json(200, {"ok": True, "time": now_iso()})

        if path == "/api/state" and method == "GET":
            with DB_LOCK:
                conn = get_db()
                try:
                    return self.send_json(200, state_payload(conn))
                finally:
                    conn.close()

        if path == "/api/sessions" and method == "GET":
            with DB_LOCK:
                conn = get_db()
                try:
                    rows = conn.execute("SELECT * FROM sessions ORDER BY date ASC, id ASC").fetchall()
                    return self.send_json(200, {"sessions": [row_to_dict(r) for r in rows]})
                finally:
                    conn.close()

        if path == "/api/sessions" and method == "POST":
            data = parse_session(self.read_json())
            ts = now_iso()
            with DB_LOCK:
                conn = get_db()
                try:
                    cur = conn.execute(
                        """INSERT INTO sessions
                           (date, meter_before, meter_after, pct_before, pct_after, note, created_at, updated_at)
                           VALUES (?,?,?,?,?,?,?,?)""",
                        (data["date"], data["meter_before"], data["meter_after"], data["pct_before"],
                         data["pct_after"], data["note"], ts, ts),
                    )
                    conn.commit()
                    row = fetch_session(conn, cur.lastrowid)
                    return self.send_json(201, {"session": row})
                finally:
                    conn.close()

        m = re.match(r"^/api/sessions/(\d+)$", path)
        if m:
            sid = int(m.group(1))
            if method == "PUT":
                data = parse_session(self.read_json())
                ts = now_iso()
                with DB_LOCK:
                    conn = get_db()
                    try:
                        exists = conn.execute("SELECT id FROM sessions WHERE id=?", (sid,)).fetchone()
                        if not exists:
                            return self.send_error_json(404, "Запись не найдена")
                        conn.execute(
                            """UPDATE sessions SET date=?, meter_before=?, meter_after=?, pct_before=?,
                               pct_after=?, note=?, updated_at=? WHERE id=?""",
                            (data["date"], data["meter_before"], data["meter_after"], data["pct_before"],
                             data["pct_after"], data["note"], ts, sid),
                        )
                        conn.commit()
                        return self.send_json(200, {"session": fetch_session(conn, sid)})
                    finally:
                        conn.close()
            if method == "DELETE":
                with DB_LOCK:
                    conn = get_db()
                    try:
                        cur = conn.execute("DELETE FROM sessions WHERE id=?", (sid,))
                        conn.commit()
                        if cur.rowcount == 0:
                            return self.send_error_json(404, "Запись не найдена")
                        return self.send_json(200, {"ok": True})
                    finally:
                        conn.close()

        if path == "/api/settings" and method == "PUT":
            data = self.read_json()
            cap = parse_num((data or {}).get("capacity"), "Ёмкость батареи", required=True, minimum=0.1, maximum=10000)
            with DB_LOCK:
                conn = get_db()
                try:
                    conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('capacity', ?)", (str(cap),))
                    conn.commit()
                    return self.send_json(200, {"capacity": cap})
                finally:
                    conn.close()

        if path == "/api/export.csv" and method == "GET":
            with DB_LOCK:
                conn = get_db()
                try:
                    payload = state_payload(conn)
                finally:
                    conn.close()
            body = make_csv(payload)
            fname = f"ev-charging-{date.today().isoformat()}.csv"
            return self.send_bytes(200, body, "text/csv; charset=utf-8", {
                "Content-Disposition": f'attachment; filename="{fname}"',
                "Cache-Control": "no-store",
            })

        if path == "/api/export.json" and method == "GET":
            with DB_LOCK:
                conn = get_db()
                try:
                    payload = state_payload(conn)
                finally:
                    conn.close()
            payload = {
                "app": "ev-charging",
                "version": 1,
                "exported_at": now_iso(),
                "capacity": payload["capacity"],
                "sessions": payload["sessions"],
            }
            body = json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")
            fname = f"ev-charging-backup-{date.today().isoformat()}.json"
            return self.send_bytes(200, body, "application/json; charset=utf-8", {
                "Content-Disposition": f'attachment; filename="{fname}"',
                "Cache-Control": "no-store",
            })

        if path == "/api/export.db" and method == "GET":
            tmp = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
            tmp.close()
            try:
                with DB_LOCK:
                    src = get_db()
                    try:
                        dst = sqlite3.connect(tmp.name)
                        try:
                            src.backup(dst)
                        finally:
                            dst.close()
                    finally:
                        src.close()
                with open(tmp.name, "rb") as fh:
                    body = fh.read()
            finally:
                try:
                    os.unlink(tmp.name)
                except OSError:
                    pass
            fname = f"ev-charging-db-{date.today().isoformat()}.db"
            return self.send_bytes(200, body, "application/octet-stream", {
                "Content-Disposition": f'attachment; filename="{fname}"',
                "Cache-Control": "no-store",
            })

        if path == "/api/import" and method == "POST":
            data = self.read_json()
            if not isinstance(data, dict) or not isinstance(data.get("sessions"), list):
                raise ValueError("Некорректный файл резервной копии")
            cap_val = data.get("capacity")
            cap = None
            if cap_val is not None:
                cap = parse_num(cap_val, "Ёмкость батареи", required=True, minimum=0.1, maximum=10000)
            parsed = []
            for item in data["sessions"]:
                parsed.append(parse_session(item))
            ts = now_iso()
            with DB_LOCK:
                conn = get_db()
                try:
                    conn.execute("DELETE FROM sessions")
                    for s in parsed:
                        conn.execute(
                            """INSERT INTO sessions
                               (date, meter_before, meter_after, pct_before, pct_after, note, created_at, updated_at)
                               VALUES (?,?,?,?,?,?,?,?)""",
                            (s["date"], s["meter_before"], s["meter_after"], s["pct_before"],
                             s["pct_after"], s["note"], ts, ts),
                        )
                    if cap is not None:
                        conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES('capacity', ?)", (str(cap),))
                    conn.commit()
                    return self.send_json(200, state_payload(conn))
                finally:
                    conn.close()

        return self.send_error_json(404, "Не найдено")

    # ---------- static ----------
    def handle_static(self, path):
        if path in ("", "/"):
            rel = "index.html"
        else:
            rel = path.lstrip("/")
        full = os.path.normpath(os.path.join(STATIC_DIR, rel))
        if not (full == STATIC_DIR or full.startswith(STATIC_DIR + os.sep)) or not os.path.isfile(full):
            # SPA fallback (only for paths that look like routes, not missing assets)
            if "." in os.path.basename(path):
                return self.send_bytes(404, b"Not found", "text/plain; charset=utf-8")
            full = os.path.join(STATIC_DIR, "index.html")
            rel = "index.html"
        ext = os.path.splitext(full)[1].lower()
        ctype = MIME.get(ext, "application/octet-stream")
        with open(full, "rb") as fh:
            body = fh.read()
        if rel.startswith("icons/"):
            cache = "public, max-age=86400"
        else:
            cache = "no-cache"
        self.send_bytes(200, body, ctype, {"Cache-Control": cache})


def main():
    init_db()
    ThreadingHTTPServer.allow_reuse_address = True
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"EV charging server listening on 0.0.0.0:{PORT}, DB={DB_PATH}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
