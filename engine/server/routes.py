"""Every /api endpoint the website uses. The paths, bodies and replies match the old Spring Boot backend,
so the website needs no change."""
from __future__ import annotations
import asyncio
import gzip
import math
import random
import threading
import time

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ValidationError

from service import app as engine          # the simulator and the ML model (functions only; this module's API replaces its routes)
from simulator.scenarios import get_scenarios

from . import settings
from .auth import Principal, make_token, require_admin, require_user, verify_password
from .core import core
from .live import ConflictError, Hub, dumps

router = APIRouter()
PROBE = random.Random(0x534E).randbytes(128 * 1024)       # a small download that lets the browser measure its own link
_compare_gate = threading.Semaphore(1)                    # one comparison at a time keeps memory low on a 512 MB host
_failures: dict[str, list[float]] = {}                    # login failures per (client, username), to slow guessing


def err(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status)


# ---------------------------------------------------------------------------------------------------
# accounts
# ---------------------------------------------------------------------------------------------------
class Credentials(BaseModel):
    username: str | None = None
    password: str | None = None


class NewUser(Credentials):
    role: str | None = None


def _token_body(username: str, role: str) -> dict:
    return {"token": make_token(username, role), "username": username, "role": role}


def _throttled(key: str) -> bool:
    now = time.time()
    recent = [t for t in _failures.get(key, []) if now - t < 600]
    _failures[key] = recent
    return len(recent) >= 8


@router.post("/auth/login")
def login(req: Credentials, request: Request):
    ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (request.client.host if request.client else "")
    key = f"{ip}|{(req.username or '').lower()}"
    if _throttled(key):
        return err(429, "Too many failed sign-ins. Wait a few minutes and try again.")
    user = core.users.find(req.username) if req.username else None
    if not user or not verify_password(req.password or "", user["password_hash"]):
        _failures.setdefault(key, []).append(time.time())
        return err(401, "Invalid username or password")
    _failures.pop(key, None)
    return _token_body(user["username"], user["role"])


@router.post("/auth/register")
def register(req: Credentials):
    """Public sign-up always makes a viewer, never an admin."""
    username = (req.username or "").strip()
    if not settings.USERNAME_RE.fullmatch(username):
        return err(400, "Username must be 3–50 characters and use only letters, numbers, dot, dash or underscore.")
    pw = req.password or ""
    if len(pw) < 8 or len(pw.encode()) > 72:
        return err(400, "Password must be at least 8 characters and no longer than 72 bytes.")
    if core.users.exists(username) or core.users.create(username, pw, "viewer") is None:
        return err(409, "That username is already taken.")
    return JSONResponse(_token_body(username, "viewer"), status_code=201)


@router.get("/auth/me")
def me(user: Principal = Depends(require_user)):
    return {"username": user.username, "roles": [f"ROLE_{user.role.upper()}"]}


@router.post("/auth/users")
def create_user(req: NewUser, user: Principal = Depends(require_admin)):
    role = "admin" if (req.role or "").lower() == "admin" else "viewer"
    if not (req.username or "").strip() or len(req.password or "") < 6:
        return err(400, "Username required and password needs 6+ characters")
    if not settings.USERNAME_RE.fullmatch(req.username.strip()):
        return err(400, "Username must be 3–50 characters and use only letters, numbers, dot, dash or underscore.")
    if len((req.password or "").encode()) > 72:
        return err(400, "Password must be no longer than 72 bytes.")
    new_id = core.users.create(req.username.strip(), req.password, role)
    if new_id is None:
        return err(409, "Username already exists")
    return JSONResponse({"id": new_id, "username": req.username.strip(), "role": role}, status_code=201)


# ---------------------------------------------------------------------------------------------------
# simulator information, model, comparison
# ---------------------------------------------------------------------------------------------------
@router.get("/topology")
def topology(user: Principal = Depends(require_user)):
    return engine.topology(live=False)


@router.get("/scenarios")
def scenarios(user: Principal = Depends(require_user)):
    return engine.scenarios()


@router.get("/model")
def model(user: Principal = Depends(require_user)):
    return engine.model_info()


@router.post("/predict")
def predict(body: dict, user: Principal = Depends(require_user)):
    try:
        return engine.predict(engine.PredictReq(**body))
    except ValidationError as e:
        raise HTTPException(422, str(e.errors()[0]["msg"]))


@router.post("/compare")
def compare(body: dict, request: Request, user: Principal = Depends(require_user)):
    try:
        req = engine.CompareReq(**body)
    except ValidationError as e:
        raise HTTPException(422, str(e.errors()[0]["msg"]))
    if req.scenario not in get_scenarios():
        raise HTTPException(422, "unknown scenario")
    req.ticks = min(req.ticks, settings.MAX_COMPARE_TICKS)
    if not _compare_gate.acquire(blocking=False):
        raise ConflictError("Another comparison is running. Try again in a few seconds.")
    try:
        payload = dumps(engine.compare(req)).encode()
    finally:
        _compare_gate.release()
    headers = {"Vary": "Accept-Encoding"}
    if "gzip" in request.headers.get("accept-encoding", ""):
        payload, headers["Content-Encoding"] = gzip.compress(payload, 5), "gzip"      # a replay is several MB of plain JSON
    return Response(payload, media_type="application/json", headers=headers)


# ---------------------------------------------------------------------------------------------------
# run history
# ---------------------------------------------------------------------------------------------------
@router.get("/runs")
def runs(user: Principal = Depends(require_user)):
    return core.telemetry.runs()


@router.get("/runs/{run_id}/metrics")
def run_metrics(run_id: int, user: Principal = Depends(require_user)):
    return core.telemetry.run_metrics(run_id)


@router.delete("/runs/{run_id}")
def delete_run(run_id: int, user: Principal = Depends(require_admin)):
    return Response(status_code=204) if core.telemetry.delete_run(run_id) else Response(status_code=404)


# ---------------------------------------------------------------------------------------------------
# live sessions: shared demo (/session) and per-user private simulations (/private/session)
# ---------------------------------------------------------------------------------------------------
class StartReq(BaseModel):
    scenario: str | None = None
    mode: str | None = None
    seed: int | None = None
    source: str | None = None


class ModeReq(BaseModel):
    mode: str


class SurgeReq(BaseModel):
    multiplier: float | None = None
    duration: int | None = None


class FailReq(BaseModel):
    link: str | None = None
    duration: int | None = None


class SampleReq(BaseModel):
    mbps: float
    rttMs: float | None = None


def _start_args(req: StartReq | None, default_scenario: str, default_mode: str, sources: tuple[str, ...]):
    r = req or StartReq()
    scenario, mode, source = r.scenario or default_scenario, r.mode or default_mode, r.source or "synthetic"
    if scenario not in get_scenarios():
        raise HTTPException(422, "unknown scenario")
    if mode not in ("normal", "smartnet"):
        raise HTTPException(422, "mode must be normal or smartnet")
    if source not in sources:
        raise HTTPException(422, "unknown traffic source")
    return scenario, mode, 42 if r.seed is None else r.seed, source


def _check_sample(r: SampleReq):
    if not math.isfinite(r.mbps) or r.mbps < 0 or r.mbps > 1000 or (
            r.rttMs is not None and (not math.isfinite(r.rttMs) or r.rttMs < 0 or r.rttMs > 10000)):
        raise HTTPException(400, "Invalid client network measurement.")


def _probe() -> Response:
    return Response(PROBE, media_type="application/octet-stream", headers={"Cache-Control": "no-store, must-revalidate"})


async def _stream(hub: Hub, first: str | None) -> StreamingResponse:
    sub = hub.subscribe(asyncio.get_running_loop())

    async def events():
        try:
            if first:
                yield f"event: tick\ndata: {first}\n\n"
            while True:
                try:
                    data = await asyncio.wait_for(sub.q.get(), timeout=15)
                except asyncio.TimeoutError:
                    yield ": ping\n\n"          # keeps proxies from closing a quiet stream
                    continue
                if data is None:
                    return
                yield f"event: tick\ndata: {data}\n\n"
        finally:
            hub.unsubscribe(sub)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"})


# ---- shared demo -----------------------------------------------------------------------------------
@router.get("/session/state")
def shared_state(user: Principal = Depends(require_user)):
    if not user.admin:
        core.shared.ensure_running()       # a viewer must never land on an empty page after the service woke up
    return core.shared.state()


@router.get("/session/stream")
async def shared_stream(user: Principal = Depends(require_user)):
    await run_in_threadpool(core.shared.ensure_running)
    run = core.shared.run
    return await _stream(core.shared.hub, run.last if run else None)


@router.post("/session/start")
def shared_start(req: StartReq | None = None, user: Principal = Depends(require_admin)):
    scenario, mode, seed, source = _start_args(req, "surge", "smartnet", ("synthetic", "trace", "live"))
    return core.shared.start(scenario, mode, seed, source, user.username)


@router.get("/session/network-probe")
def shared_probe(user: Principal = Depends(require_admin)):
    return _probe()


@router.post("/session/live-sample")
def shared_sample(req: SampleReq, user: Principal = Depends(require_admin)):
    _check_sample(req)
    core.shared.update_live_sample(user.username, req.mbps, req.rttMs)
    return {"ok": True}


@router.post("/session/mode")
def shared_mode(req: ModeReq, user: Principal = Depends(require_admin)):
    if req.mode not in ("normal", "smartnet"):
        raise HTTPException(422, "mode must be normal or smartnet")
    core.shared.set_mode(req.mode)
    return core.shared.state()


@router.post("/session/surge")
def shared_surge(req: SurgeReq | None = None, user: Principal = Depends(require_admin)):
    r = req or SurgeReq()
    core.shared.surge(2.4 if r.multiplier is None else r.multiplier, 120 if r.duration is None else r.duration)
    return core.shared.state()


@router.post("/session/fail")
def shared_fail(req: FailReq | None = None, user: Principal = Depends(require_admin)):
    r = req or FailReq()
    core.shared.fail_link(r.link or "C2-D2", 120 if r.duration is None else r.duration)
    return core.shared.state()


@router.post("/session/clear")
def shared_clear(user: Principal = Depends(require_admin)):
    core.shared.clear()
    return core.shared.state()


@router.post("/session/pause")
def shared_pause(user: Principal = Depends(require_admin)):
    core.shared.pause()
    return core.shared.state()


@router.post("/session/resume")
def shared_resume(user: Principal = Depends(require_admin)):
    core.shared.resume()
    return core.shared.state()


@router.post("/session/stop")
def shared_stop(user: Principal = Depends(require_admin)):
    return core.shared.stop()


# ---- private simulations (any signed-in user) -------------------------------------------------------
@router.get("/private/session/state")
def private_state(user: Principal = Depends(require_user)):
    return core.private.state(user.username)


@router.get("/private/session/stream")
async def private_stream(user: Principal = Depends(require_user)):
    run = core.private.get(user.username)
    return await _stream(run.hub, run.last)


@router.post("/private/session/start")
def private_start(req: StartReq | None = None, user: Principal = Depends(require_user)):
    scenario, mode, seed, source = _start_args(req, "normal", "smartnet", ("synthetic", "live", "admin"))
    return core.private.start(user.username, scenario, mode, seed, source)


@router.get("/private/session/network-probe")
def private_probe(user: Principal = Depends(require_user)):
    return _probe()


@router.post("/private/session/live-sample")
def private_sample(req: SampleReq, user: Principal = Depends(require_user)):
    _check_sample(req)
    core.private.update_live_sample(user.username, req.mbps, req.rttMs)
    return {"ok": True}


@router.post("/private/session/mode")
def private_mode(req: ModeReq, user: Principal = Depends(require_user)):
    if req.mode not in ("normal", "smartnet"):
        raise HTTPException(422, "mode must be normal or smartnet")
    core.private.get(user.username).set_mode(req.mode)
    return core.private.state(user.username)


@router.post("/private/session/surge")
def private_surge(req: SurgeReq | None = None, user: Principal = Depends(require_user)):
    r = req or SurgeReq()
    core.private.get(user.username).surge(2.4 if r.multiplier is None else r.multiplier, 120 if r.duration is None else r.duration)
    return core.private.state(user.username)


@router.post("/private/session/fail")
def private_fail(req: FailReq | None = None, user: Principal = Depends(require_user)):
    r = req or FailReq()
    core.private.get(user.username).fail_link(r.link or "C2-D2", 120 if r.duration is None else r.duration)
    return core.private.state(user.username)


@router.post("/private/session/clear")
def private_clear(user: Principal = Depends(require_user)):
    core.private.get(user.username).clear()
    return core.private.state(user.username)


@router.post("/private/session/pause")
def private_pause(user: Principal = Depends(require_user)):
    core.private.get(user.username).paused = True
    return core.private.state(user.username)


@router.post("/private/session/resume")
def private_resume(user: Principal = Depends(require_user)):
    core.private.get(user.username).paused = False
    return core.private.state(user.username)


@router.post("/private/session/stop")
def private_stop(user: Principal = Depends(require_user)):
    return core.private.stop(user.username)


@router.api_route("/{rest:path}", methods=["GET", "POST", "PUT", "DELETE"], include_in_schema=False)
def unknown(rest: str):
    """So a wrong API address is a clear 404, not the website's home page."""
    raise HTTPException(404, "Unknown API address.")
