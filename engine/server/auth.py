"""Accounts, passwords (bcrypt) and login tokens (JWT). Same rules as the old Spring Boot backend."""
from __future__ import annotations
import logging
import time
from typing import NamedTuple

import bcrypt
import jwt
import psycopg2.errors
from fastapi import HTTPException, Request

from . import settings
from .db import Db

log = logging.getLogger("smartnet.auth")
_secret: str | None = None


class Principal(NamedTuple):
    username: str
    role: str   # "admin" or "viewer"

    @property
    def admin(self) -> bool:
        return self.role == "admin"


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt(rounds=10)).decode()


def verify_password(pw: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(pw.encode(), hashed.encode())
    except ValueError:      # e.g. a password longer than bcrypt's 72-byte limit can never match
        return False


def _key() -> str:
    global _secret
    if _secret is None:
        _secret = settings.jwt_secret()
    return _secret


def make_token(username: str, role: str) -> str:
    now = int(time.time())
    return jwt.encode({"sub": username, "role": role, "iat": now, "exp": now + settings.JWT_EXPIRY_MINUTES * 60},
                      _key(), algorithm="HS256")


def parse_token(token: str) -> Principal | None:
    try:
        c = jwt.decode(token, _key(), algorithms=["HS256"])
        return Principal(str(c["sub"]), str(c.get("role", "viewer")).lower())
    except Exception:  # noqa: BLE001 - expired, forged or malformed: all the same to the caller
        return None


def _principal(request: Request) -> Principal | None:
    header = request.headers.get("authorization", "")
    token = header[7:] if header.startswith("Bearer ") else None
    if token is None and request.url.path.endswith("/stream"):
        token = request.query_params.get("token")      # the browser's EventSource cannot send headers
    return parse_token(token) if token else None


def require_user(request: Request) -> Principal:
    p = _principal(request)
    if p is None:
        raise HTTPException(401, "Please sign in again.")
    return p


def require_admin(request: Request) -> Principal:
    p = require_user(request)
    if not p.admin:
        raise HTTPException(403, "Only an admin can do that.")
    return p


class Users:
    def __init__(self, db: Db):
        self.db = db

    def find(self, username: str):
        rows = self.db.query("SELECT id, username, password_hash, role FROM users WHERE username=%s", (username,))
        return rows[0] if rows else None

    def exists(self, username: str) -> bool:
        return bool(self.db.query("SELECT 1 FROM users WHERE username=%s", (username,)))

    def create(self, username: str, password: str, role: str) -> int | None:
        """Returns the new id, or None if the username was taken a moment ago."""
        h = hash_password(password)
        try:
            rows = self.db.run(lambda c: (c.execute("INSERT INTO users (username, password_hash, role) VALUES (%s,%s,%s) RETURNING id",
                                                    (username, h, role)), c.fetchall())[1])
            return rows[0][0]
        except psycopg2.errors.UniqueViolation:
            return None

    def seed_admin(self):
        """Applies ADMIN_USERNAME / ADMIN_PASSWORD at every start, exactly like the old DataSeeder."""
        username, password = settings.ADMIN_USERNAME, settings.ADMIN_PASSWORD
        admin = next(iter(self.db.query("SELECT id, username, password_hash FROM users WHERE role='admin' ORDER BY id LIMIT 1")), None)
        requested = self.find(username)
        if requested and (admin is None or requested["id"] != admin["id"]):
            raise RuntimeError("ADMIN_USERNAME is already used by a non-primary account. Choose another username.")
        if admin is None:
            self.create(username, password, "admin")
        elif admin["username"] != username or not verify_password(password, admin["password_hash"]):
            self.db.execute("UPDATE users SET username=%s, password_hash=%s, role='admin' WHERE id=%s",
                            (username, hash_password(password), admin["id"]))
        log.info("Admin account synchronised from ADMIN_USERNAME and ADMIN_PASSWORD.")
