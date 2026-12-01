"""SmartNet Engine Service (FastAPI). Hosts the network simulator AND the trained ML model.
The Spring Boot backend is the only client; it adds login, saves to PostgreSQL and streams to the frontend.
    uvicorn service.app:app --port 8000        (docs at /docs)"""
from __future__ import annotations
import json, os, threading, uuid
import numpy as np
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from simulator.factory import make_simulation, default_model_path
from simulator.predictor import load_predictor, FEATURES, CLASSES
from simulator.scenarios import get_scenarios
from simulator.topology import default_network
from simulator.demand import LiveSource

app = FastAPI(title="SmartNet Engine", version="1.0")
MAX_SESSIONS = 20
_predictor = load_predictor(default_model_path())


class Session:
    def __init__(self, sim):
        self.sim, self.lock = sim, threading.Lock()


SESSIONS: dict[str, Session] = {}


def get(sid: str) -> Session:
    if sid not in SESSIONS:
        raise HTTPException(404, "unknown session")
    return SESSIONS[sid]


class NewSession(BaseModel):
    scenario: str = "surge"
    mode: str = Field("smartnet", pattern="^(normal|smartnet)$")
    seed: int = 42
    source: str = Field("synthetic", pattern="^(synthetic|trace|live)$")


class StepReq(BaseModel):
    n: int = Field(1, ge=1, le=600)


class ModeReq(BaseModel):
    mode: str = Field(pattern="^(normal|smartnet)$")


class EventReq(BaseModel):
    type: str = Field(pattern="^(surge|fail|clear)$")
    multiplier: float = 2.4
    link: str = "C2-D2"
    duration: int = 120


class LiveSample(BaseModel):
    mbps: float
    rtt_ms: float | None = None


class CompareReq(BaseModel):
    scenario: str = "surge"
    ticks: int = Field(300, ge=10, le=1200)
    seed: int = 42
    source: str = "synthetic"


class PredictReq(BaseModel):
    features: list[list[float]]


@app.get("/health")
def health():
    return {"status": "ok", "model": _predictor.name, "sessions": len(SESSIONS)}


@app.get("/topology")
def topology(live: bool = False):
    topo, flows = default_network(live=live)
    return {"nodes": [n.__dict__ for n in topo.nodes],
            "links": [{**l.__dict__, "name": topo.link_name(l.id)} for l in topo.links],
            "flows": [f.__dict__ for f in flows]}


@app.get("/scenarios")
def scenarios():
    return [{"name": s.name, "description": s.description} for s in get_scenarios().values()]


@app.get("/model")
def model_info():
    path = os.path.join(os.path.dirname(__file__), "..", "models", "metrics.json")
    return json.load(open(path)) if os.path.exists(path) else {"best": _predictor.name, "results": []}


@app.post("/predict")
def predict(req: PredictReq):
    X = np.array(req.features, dtype=float)
    if X.ndim != 2 or X.shape[1] != len(FEATURES):
        raise HTTPException(422, f"each row needs {len(FEATURES)} values: {FEATURES}")
    p = _predictor.predict(X)
    return {"classes": CLASSES, "probabilities": p.tolist(),
            "predicted": [CLASSES[i] for i in p.argmax(1)], "model": _predictor.name}


@app.post("/sessions")
def new_session(req: NewSession):
    if req.scenario not in get_scenarios():
        raise HTTPException(422, "unknown scenario")
    if len(SESSIONS) >= MAX_SESSIONS:
        raise HTTPException(429, "too many sessions")
    sim = make_simulation(req.scenario, req.mode, req.seed, req.source)
    sid = uuid.uuid4().hex[:12]
    SESSIONS[sid] = Session(sim)
    return {"session_id": sid, "scenario": req.scenario, "mode": req.mode, "source": req.source}


@app.post("/sessions/{sid}/step")
def step(sid: str, req: StepReq = StepReq()):
    s = get(sid)
    with s.lock:
        snaps = [s.sim.step() for _ in range(req.n)]
        if isinstance(s.sim.source, LiveSource):
            for x in snaps:
                x["live"] = {"mbps": s.sim.source.mbps, "rtt_ms": s.sim.source.rtt_ms}
    return snaps


@app.post("/sessions/{sid}/mode")
def set_mode(sid: str, req: ModeReq):
    s = get(sid)
    with s.lock:
        s.sim.mode = req.mode
    return {"mode": req.mode}


@app.post("/sessions/{sid}/events")
def event(sid: str, req: EventReq):
    s = get(sid)
    with s.lock:
        if req.type == "surge":
            s.sim.inject_surge(req.multiplier, req.duration)
        elif req.type == "fail":
            if req.link not in s.sim.topo.link_by_name:
                raise HTTPException(422, "unknown link")
            s.sim.fail_link(req.link, req.duration)
        else:
            s.sim.clear_events()
    return {"ok": True}


@app.post("/sessions/{sid}/live")
def live_sample(sid: str, req: LiveSample):
    """For an external agent on the presenter laptop (instead of the built-in sampler)."""
    s = get(sid)
    if not isinstance(s.sim.source, LiveSource):
        raise HTTPException(409, "session is not a live session")
    s.sim.source.update(req.mbps, req.rtt_ms)
    return {"ok": True}


@app.delete("/sessions/{sid}")
def close(sid: str):
    s = SESSIONS.pop(sid, None)
    return {"closed": bool(s)}


@app.post("/compare")
def compare(req: CompareReq):
    """Replay the SAME traffic through both modes (the fair-comparison / replay button)."""
    out = {}
    for mode in ("normal", "smartnet"):
        sim = make_simulation(req.scenario, mode, req.seed, req.source if req.source != "live" else "synthetic")
        frames = [sim.step() for _ in range(req.ticks)]
        series = [frame["metrics"] for frame in frames]
        keys = series[0].keys()
        out[mode] = {"frames": frames, "series": series,
                     "average": {k: float(np.mean([m[k] for m in series])) for k in keys},
                     "peak": {k: float(np.max([m[k] for m in series])) for k in keys}}
    return {"scenario": req.scenario, "ticks": req.ticks, **out}
