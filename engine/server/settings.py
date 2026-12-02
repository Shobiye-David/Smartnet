"""All configuration comes from environment variables (on Render: the service's Environment tab)."""
from __future__ import annotations
import hashlib
import logging
import os
import re

log = logging.getLogger("smartnet.settings")


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


USERNAME_RE = re.compile(r"[A-Za-z0-9._-]{3,50}")

DATABASE_URL = _env("DATABASE_URL")
ADMIN_USERNAME = _env("ADMIN_USERNAME")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")      # not stripped: a password may start or end with a space
PERSIST_TELEMETRY = _env("PERSIST_TELEMETRY", "true").lower() != "false"
PERSIST_FULL = _env("PERSIST_LEVEL", "metrics").lower() == "full"   # metrics = one summary row per second (tiny)
JWT_EXPIRY_MINUTES = 480
STATIC_DIR = _env("STATIC_DIR", os.path.join(os.path.dirname(__file__), "..", "static"))
SCHEMA_FILE = _env("SCHEMA_FILE", os.path.join(os.path.dirname(__file__), "schema.sql"))
# With nobody watching, the simulation is parked after this long (frees the CPU, stops writing to the database).
IDLE_PARK_SECONDS = int(_env("IDLE_PARK_SECONDS", "300"))
# Render sets RENDER_EXTERNAL_URL. While someone is watching, the service pings itself so that Render does not
# put it to sleep during a long demo (Render only counts inbound requests as activity, not an open live stream).
PUBLIC_URL = _env("RENDER_EXTERNAL_URL") or _env("PUBLIC_URL")
MAX_COMPARE_TICKS = 600


def jwt_secret() -> str:
    s = os.environ.get("JWT_SECRET", "").strip()
    if s:
        return s
    # Without JWT_SECRET, derive a stable secret from values only the owner knows. A fixed default would be public
    # (it would sit in the repo), and a random one would sign everyone out each time Render wakes the service.
    log.warning("JWT_SECRET is not set. Using a secret derived from ADMIN_PASSWORD. Set JWT_SECRET to a long random string.")
    return hashlib.sha256(f"smartnet|{ADMIN_PASSWORD}|{DATABASE_URL}".encode()).hexdigest()


def problems() -> list[str]:
    out = []
    if not DATABASE_URL:
        out.append("DATABASE_URL is not set. Paste your Neon connection string into the service's environment variables.")
    if not USERNAME_RE.fullmatch(ADMIN_USERNAME):
        out.append("ADMIN_USERNAME must be 3 to 50 characters using letters, numbers, dots, dashes or underscores.")
    if len(ADMIN_PASSWORD) < 8 or len(ADMIN_PASSWORD.encode()) > 72:
        out.append("ADMIN_PASSWORD must be at least 8 characters and no longer than 72 bytes.")
    return out
