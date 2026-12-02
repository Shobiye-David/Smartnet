"""PostgreSQL access (Neon, Supabase or local). Short, retrying calls: a free database sleeps and drops connections."""
from __future__ import annotations
import datetime as dt
import decimal
import logging
import threading
import time
import urllib.parse as up

import psycopg2
import psycopg2.extras
import psycopg2.pool

log = logging.getLogger("smartnet.db")


def clean_dsn(raw: str) -> str:
    """Accepts the string exactly as Neon shows it. channel_binding is dropped (as the old Java backend did)."""
    u = up.urlsplit(raw.strip())
    query = "&".join(p for p in (u.query or "").split("&") if p and not p.startswith("channel_binding"))
    return up.urlunsplit((u.scheme, u.netloc, u.path, query, ""))


def jsonable(v):
    """Rows from the database -> something json.dumps accepts."""
    if isinstance(v, dict):
        return {k: jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [jsonable(x) for x in v]
    if isinstance(v, decimal.Decimal):
        return float(v)
    if isinstance(v, (dt.datetime, dt.date)):
        return v.isoformat()
    return v


class Db:
    def __init__(self, dsn: str):
        self.dsn = clean_dsn(dsn)
        self._pool: psycopg2.pool.ThreadedConnectionPool | None = None
        self._lock = threading.Lock()

    def _get_pool(self):
        with self._lock:
            if self._pool is None:
                self._pool = psycopg2.pool.ThreadedConnectionPool(
                    1, 6, self.dsn, connect_timeout=20, keepalives=1, keepalives_idle=30,
                    keepalives_interval=10, keepalives_count=3)
            return self._pool

    def wait_until_ready(self, seconds: float = 90.0):
        """A sleeping Neon database needs a few seconds to wake. Keep trying instead of failing the whole start-up."""
        end, delay = time.monotonic() + seconds, 1.0
        while True:
            try:
                self.run(lambda c: c.execute("SELECT 1"))
                return
            except Exception as e:  # noqa: BLE001
                if time.monotonic() > end:
                    raise
                log.warning("Database not ready yet (%s). Retrying...", str(e).strip().splitlines()[0] if str(e).strip() else e)
                time.sleep(delay)
                delay = min(delay * 1.5, 5.0)

    def run(self, fn, dict_rows: bool = False):
        """fn(cursor) runs in one transaction. A dropped connection is replaced and the call is tried once more."""
        last: Exception | None = None
        for _ in range(2):
            pool = self._get_pool()
            conn = pool.getconn()
            try:
                factory = psycopg2.extras.RealDictCursor if dict_rows else None
                with conn.cursor(cursor_factory=factory) as cur:
                    out = fn(cur)
                conn.commit()
                pool.putconn(conn)
                return out
            except (psycopg2.OperationalError, psycopg2.InterfaceError) as e:
                last = e
                try:
                    pool.putconn(conn, close=True)
                except Exception:  # noqa: BLE001
                    pass
            except Exception:
                try:
                    conn.rollback()
                finally:
                    pool.putconn(conn)
                raise
        assert last is not None
        raise last

    def query(self, sql: str, params=()):
        return jsonable(self.run(lambda c: (c.execute(sql, params), c.fetchall())[1], dict_rows=True))

    def execute(self, sql: str, params=()) -> int:
        return self.run(lambda c: (c.execute(sql, params), c.rowcount)[1])

    def close(self):
        if self._pool is not None:
            self._pool.closeall()
