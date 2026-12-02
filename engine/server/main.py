"""SmartNet as ONE service: website + login + API + live stream + simulator + ML model, in one Python process.
    uvicorn server.main:app --port 8000          (run from the engine folder)

Why one process: on Render's free plan every separate service sleeps on its own and has to be woken in order, and
512 MB of memory is not enough for a Java backend and the Python engine side by side. One Python process uses
about 200 MB and wakes once."""
from __future__ import annotations
import logging
import os
import threading
import time
import urllib.request
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles

from service import app as engine
from . import settings
from .auth import Users
from .core import core
from .db import Db
from .live import BadRequest, ConflictError, ForbiddenError, PrivateSessions, SharedSession, reap
from .routes import router
from .telemetry import Telemetry

log = logging.getLogger("smartnet")
KEEPALIVE_EVERY = 480       # seconds; Render sleeps a free service after 15 quiet minutes


def _init_core():
    db = Db(settings.DATABASE_URL)
    db.wait_until_ready()
    with open(settings.SCHEMA_FILE, encoding="utf-8") as f:
        script = f.read()
    db.run(lambda c: c.execute(script))
    users = Users(db)
    users.seed_admin()
    telemetry = Telemetry(db, settings.PERSIST_TELEMETRY, settings.PERSIST_FULL)
    telemetry.close_orphans()
    telemetry.start()
    model = engine._predictor.name
    shared = SharedSession(telemetry, model, engine.topology, settings.PERSIST_TELEMETRY)
    core.db, core.users, core.telemetry, core.shared, core.private = db, users, telemetry, shared, PrivateSessions(shared, model)
    log.info("Ready. Model: %s", model)


def _housekeeping(stop: threading.Event):
    last_ping = time.monotonic()
    while not stop.wait(30):
        try:
            reap(core.shared, core.private, settings.IDLE_PARK_SECONDS)
            watching = core.shared.hub.count() > 0 or core.private.watching()
            if watching and settings.PUBLIC_URL and time.monotonic() - last_ping > KEEPALIVE_EVERY:
                last_ping = time.monotonic()
                urllib.request.urlopen(settings.PUBLIC_URL.rstrip("/") + "/health", timeout=10).read()
        except Exception as e:  # noqa: BLE001
            log.warning("Housekeeping: %s", e)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    errors = settings.problems()
    if errors:
        for e in errors:
            log.error(e)
        raise RuntimeError("Configuration problem: " + " ".join(errors))
    await run_in_threadpool(_init_core)
    stop = threading.Event()
    threading.Thread(target=_housekeeping, args=(stop,), name="housekeeping", daemon=True).start()
    yield
    stop.set()
    core.private.stop_all()
    core.shared.stop()
    core.telemetry.stop()
    core.db.close()


app = FastAPI(title="SmartNet", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(ConflictError)
async def _conflict(_: Request, e: ConflictError):
    return JSONResponse({"error": str(e)}, status_code=409)


@app.exception_handler(ForbiddenError)
async def _forbidden(_: Request, e: ForbiddenError):
    return JSONResponse({"error": str(e)}, status_code=403)


@app.exception_handler(BadRequest)
async def _bad(_: Request, e: BadRequest):
    return JSONResponse({"detail": str(e)}, status_code=422)


@app.middleware("http")
async def _headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    return resp


app.add_middleware(GZipMiddleware, minimum_size=1024)


@app.get("/health")
def health(deep: bool = False):
    """Render's health check. Cheap on purpose: it must not wake the database. ?deep=1 also checks the database."""
    out = {"status": "ok"}
    if deep:
        core.db.run(lambda c: c.execute("SELECT 1"))
        out["database"] = "ok"
    return out


class Site(StaticFiles):
    """The built website. Unknown paths get index.html (a single-page app); hashed files are cached for a year."""

    async def get_response(self, path, scope):
        try:
            resp = await super().get_response(path, scope)
        except HTTPException as e:
            if e.status_code != 404 or "." in path.rsplit("/", 1)[-1]:
                raise           # a missing FILE (a .glb model, an image) is a real 404, not the home page
            resp = await super().get_response("index.html", scope)
        resp.headers["Cache-Control"] = "public, max-age=31536000, immutable" if path.startswith("assets/") else "no-cache"
        return resp


app.include_router(router, prefix="/api")
if os.path.isdir(settings.STATIC_DIR):
    app.mount("/", Site(directory=settings.STATIC_DIR, html=True), name="site")
else:
    @app.get("/")
    def no_site():
        return {"status": "ok", "note": "The website is not built here. Run `npm run build` in frontend and set STATIC_DIR."}
