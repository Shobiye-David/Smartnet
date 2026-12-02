"""The shared objects, created once at start-up (see main.py) and used by the routes."""
from __future__ import annotations


class Core:
    db = None
    users = None
    telemetry = None
    shared = None
    private = None


core = Core()
