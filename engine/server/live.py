"""Live simulations: the one shared demo and the private simulations, each ticking once per second and streaming
every snapshot to the browsers watching it (Server-Sent Events).

Why it parks: a simulation only ticks while someone is watching. With nobody connected it stops stepping, and after
IDLE_PARK_SECONDS the shared demo is closed (its run saved). That keeps a free database small and the CPU idle."""
from __future__ import annotations
import asyncio
import json
import logging
import threading
import time

from simulator.demand import LiveSource
from simulator.factory import make_simulation

log = logging.getLogger("smartnet.live")
FRESH_SECONDS = 25      # a browser measurement older than this is no longer "live"
MAX_PRIVATE = 19


class ConflictError(Exception):
    """Mapped to HTTP 409 with {"error": message}."""


class ForbiddenError(Exception):
    """Mapped to HTTP 403 with {"error": message}."""


class BadRequest(Exception):
    """Mapped to HTTP 422."""


def _np(o):
    if hasattr(o, "item"):
        return o.item()
    if hasattr(o, "tolist"):
        return o.tolist()
    raise TypeError(f"not JSON serialisable: {type(o)}")


def dumps(o) -> str:
    return json.dumps(o, separators=(",", ":"), default=_np)


class _Sub:
    __slots__ = ("loop", "q")

    def __init__(self, loop):
        self.loop, self.q = loop, asyncio.Queue(maxsize=20)


class Hub:
    """Fans snapshots out to every open stream. Created on the event loop, fed from the ticking threads."""

    def __init__(self):
        self._subs: set[_Sub] = set()
        self._lock = threading.Lock()
        self._empty_since: float | None = time.monotonic()

    def subscribe(self, loop) -> _Sub:
        s = _Sub(loop)
        with self._lock:
            self._subs.add(s)
            self._empty_since = None
        return s

    def unsubscribe(self, s: _Sub):
        with self._lock:
            self._subs.discard(s)
            if not self._subs:
                self._empty_since = time.monotonic()

    def count(self) -> int:
        return len(self._subs)

    def idle_for(self) -> float:
        with self._lock:
            return 0.0 if self._empty_since is None else time.monotonic() - self._empty_since

    def mark_idle_now(self):
        with self._lock:
            if not self._subs:
                self._empty_since = time.monotonic()

    @staticmethod
    def _put(s: _Sub, payload):
        if s.q.full():
            try:
                s.q.get_nowait()        # a slow browser skips old ticks instead of piling them up
            except asyncio.QueueEmpty:
                pass
        s.q.put_nowait(payload)

    def publish(self, payload: str | None):
        with self._lock:
            subs = list(self._subs)
        for s in subs:
            try:
                s.loop.call_soon_threadsafe(self._put, s, payload)
            except RuntimeError:        # event loop already closed (shutting down)
                pass


class Run:
    """One simulation and the thread that steps it every second."""

    def __init__(self, hub: Hub, scenario: str, mode: str, seed: int, source: str, watch_idle: bool = True):
        self.hub, self.scenario, self.mode, self.seed, self.source = hub, scenario, mode, seed, source
        self.sim = make_simulation(scenario, mode, seed, source)
        self.lock = threading.Lock()
        self.paused = False
        self.ticks = 0
        self.last: str | None = None
        self.watch_idle = watch_idle
        self.on_tick = None
        self.before_tick = None
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def begin(self):
        self._thread = threading.Thread(target=self._loop, name="sim-tick", daemon=True)
        self._thread.start()

    def end(self):
        self._stop.set()

    def _loop(self):
        due = time.monotonic()
        while not self._stop.wait(max(0.0, due - time.monotonic())):
            due = max(due + 1.0, time.monotonic())
            if self.paused or (self.watch_idle and self.hub.count() == 0):
                due = time.monotonic() + 0.5
                continue
            try:
                self.tick()
            except Exception:  # noqa: BLE001
                log.exception("Tick failed")

    def tick(self):
        with self.lock:
            if self.before_tick:
                self.before_tick(self)
            snap = self.sim.step()
            if isinstance(self.sim.source, LiveSource):
                snap["live"] = {"mbps": self.sim.source.mbps, "rtt_ms": self.sim.source.rtt_ms}
            self.ticks += 1
        payload = dumps(snap)
        self.last = payload
        self.hub.publish(payload)
        if self.on_tick:
            try:
                self.on_tick(snap)
            except Exception:  # noqa: BLE001
                log.exception("Saving the tick failed")

    # ---- controls (all under the lock the tick uses) ---------------------------------------------
    def set_mode(self, mode: str):
        with self.lock:
            self.sim.mode = mode
            self.mode = mode

    def surge(self, multiplier: float, duration: int):
        with self.lock:
            self.sim.inject_surge(multiplier, duration)

    def fail_link(self, link: str, duration: int):
        with self.lock:
            if link not in self.sim.topo.link_by_name:
                raise BadRequest("unknown link")
            self.sim.fail_link(link, duration)

    def clear(self):
        with self.lock:
            self.sim.clear_events()

    def feed_live(self, mbps: float, rtt_ms: float | None):
        with self.lock:
            if isinstance(self.sim.source, LiveSource):
                self.sim.source.update(mbps, rtt_ms)


def _clamp_sample(mbps: float, rtt_ms: float | None):
    return max(0.01, min(500.0, mbps)), (None if rtt_ms is None else max(0.0, min(10000.0, rtt_ms)))


class SharedSession:
    """The one shared demo everybody sees."""

    def __init__(self, telemetry, model_name: str, topology_fn, persist: bool):
        self.hub = Hub()
        self.telemetry, self.model, self._topology, self.persist = telemetry, model_name, topology_fn, persist
        self._lock = threading.RLock()
        self.run: Run | None = None
        self.run_id: int | None = None
        self.mode, self.scenario, self.source = "smartnet", "surge", "synthetic"
        self.owner: str | None = None
        self._sample: tuple[float, float | None, float] | None = None

    # ---- lifecycle -------------------------------------------------------------------------------
    def start(self, scenario: str, mode: str, seed: int, source: str, owner: str | None):
        with self._lock:
            self.stop()
            run = Run(self.hub, scenario, mode, seed, source, watch_idle=True)
            self.scenario, self.mode, self.source = scenario, mode, source
            self.owner = owner if source == "live" else None
            self._sample = None
            self.run_id = None
            if self.persist:
                try:
                    self.telemetry.ensure_static(self._topology(live=True))
                    self.run_id = self.telemetry.create_run(scenario, mode, source, seed, self.model)
                    self.telemetry.log(self.run_id, "INFO", f"Session started: {scenario}/{mode}/{source}")
                except Exception:  # noqa: BLE001
                    log.exception("Could not prepare the database for this run; continuing without saving it")
                    self.run_id = None
            run.on_tick = self._saved
            self.run = run
            self.hub.mark_idle_now()
            run.begin()
            return self.state()

    def _saved(self, snap: dict):
        rid = self.run_id
        if rid:
            self.telemetry.add_tick(rid, self.model, snap)

    def stop(self):
        with self._lock:
            run, rid = self.run, self.run_id
            ticks = run.ticks if run else 0
            self.run = self.run_id = self.owner = self._sample = None
        if run:
            run.end()
        if rid:
            try:
                self.telemetry.finish_run(rid, ticks)
            except Exception:  # noqa: BLE001
                log.warning("Could not close run %s", rid)
        return self.state()

    def ensure_running(self):
        """After a sleep or restart there is no session. Viewers get a calm default one so they never see an empty page."""
        with self._lock:
            if self.run is None:
                self.start("normal", "normal", 42, "synthetic", None)

    # ---- controls --------------------------------------------------------------------------------
    def _need(self) -> Run:
        run = self.run
        if run is None:
            raise ConflictError("No active session. Start one first.")
        return run

    def pause(self):
        self._need().paused = True

    def resume(self):
        self._need().paused = False

    def set_mode(self, mode: str):
        run = self._need()
        run.set_mode(mode)
        self.mode = mode
        if self.run_id:
            self.telemetry.log(self.run_id, "INFO", f"Mode switched to {mode} at tick {run.ticks}")

    def surge(self, multiplier: float, duration: int):
        run = self._need()
        run.surge(multiplier, duration)
        if self.run_id:
            self.telemetry.log(self.run_id, "WARN", f"Traffic surge x{multiplier} at tick {run.ticks}")

    def fail_link(self, link: str, duration: int):
        run = self._need()
        run.fail_link(link, duration)
        if self.run_id:
            self.telemetry.log(self.run_id, "WARN", f"Link {link} failed at tick {run.ticks}")

    def clear(self):
        self._need().clear()

    # ---- the admin's own connection, measured in the admin's browser ------------------------------
    def update_live_sample(self, username: str, mbps: float, rtt_ms: float | None):
        run = self._need()
        if self.source != "live":
            raise ConflictError("The active session is not using live traffic.")
        if self.owner is None or self.owner != username:
            raise ForbiddenError("Only the admin who started live traffic can send its measurements.")
        mbps, rtt_ms = _clamp_sample(mbps, rtt_ms)
        run.feed_live(mbps, rtt_ms)
        self._sample = (mbps, rtt_ms, time.monotonic())

    def has_fresh_admin_measurement(self) -> bool:
        s = self._sample
        return self.run is not None and self.source == "live" and self.owner is not None and s is not None \
            and time.monotonic() - s[2] < FRESH_SECONDS

    def current_admin_measurement(self):
        s = self._sample
        if not self.has_fresh_admin_measurement() or s is None:
            return None
        return {"mbps": s[0], "rtt_ms": s[1]}

    def state(self) -> dict:
        run = self.run
        return {"active": run is not None, "running": run is not None and not run.paused, "mode": self.mode,
                "scenario": self.scenario, "source": self.source, "measurementOwner": self.owner,
                "measurementFresh": self.has_fresh_admin_measurement(), "tick": run.ticks if run else 0,
                "runId": self.run_id, "model": self.model}


class PrivateRun(Run):
    def __init__(self, owner: str, provider: str, model: str, *a, **kw):
        super().__init__(*a, **kw)
        self.owner, self.provider, self.model = owner, provider, model
        self.last_self_sample: float | None = None


class PrivateSessions:
    """One isolated simulation per signed-in user. Held in memory only (nothing is saved)."""

    def __init__(self, shared: SharedSession, model_name: str):
        self.shared, self.model = shared, model_name
        self._lock = threading.RLock()
        self.runs: dict[str, PrivateRun] = {}

    def start(self, owner: str, scenario: str, mode: str, seed: int, source: str):
        with self._lock:
            self.stop(owner)
            if len(self.runs) >= MAX_PRIVATE:
                raise ConflictError("Private simulations are full. Stop an unused simulation and try again.")
            provider = "admin" if source == "admin" else "self" if source == "live" else "synthetic"
            engine_source = "synthetic" if source == "synthetic" else "live"
            sample = self.shared.current_admin_measurement() if provider == "admin" else None
            if provider == "admin" and sample is None:
                raise ConflictError("The shared admin connection has no fresh reading. Choose your live connection or synthetic traffic.")
            run = PrivateRun(owner, provider, self.model, Hub(), scenario, mode, seed, engine_source, watch_idle=True)
            if sample:
                run.feed_live(sample["mbps"], sample["rtt_ms"])
            if provider == "admin":
                run.before_tick = lambda r: self._copy_admin_sample(r)
            self.runs[owner] = run
            run.hub.mark_idle_now()
            run.begin()
            return self.state(owner)

    def _copy_admin_sample(self, run: PrivateRun):
        s = self.shared.current_admin_measurement()
        if s and isinstance(run.sim.source, LiveSource):
            run.sim.source.update(s["mbps"], s["rtt_ms"])      # called with run.lock already held

    def get(self, owner: str) -> PrivateRun:
        run = self.runs.get(owner)
        if run is None:
            raise ConflictError("No private simulation is active. Start one first.")
        return run

    def stop(self, owner: str) -> dict:
        with self._lock:
            run = self.runs.pop(owner, None)
        if run:
            run.end()
            run.hub.publish(None)       # ends the user's open stream
        return self.state(owner)

    def stop_all(self):
        for owner in list(self.runs):
            self.stop(owner)

    def update_live_sample(self, owner: str, mbps: float, rtt_ms: float | None):
        run = self.get(owner)
        if run.provider != "self":
            raise ConflictError("This private simulation is not using your live connection.")
        mbps, rtt_ms = _clamp_sample(mbps, rtt_ms)
        run.feed_live(mbps, rtt_ms)
        run.last_self_sample = time.monotonic()

    def state(self, owner: str) -> dict:
        run = self.runs.get(owner)
        if run is None:
            return {"active": False, "running": False, "mode": "normal", "scenario": "normal", "source": "synthetic", "tick": 0, "model": "unknown"}
        fresh = (self.shared.has_fresh_admin_measurement() if run.provider == "admin"
                 else run.provider == "self" and run.last_self_sample is not None and time.monotonic() - run.last_self_sample < FRESH_SECONDS)
        return {"active": True, "running": not run.paused, "mode": run.mode, "scenario": run.scenario, "source": run.source,
                "measurementProvider": run.provider, "tick": run.ticks, "model": run.model,
                "measurementOwner": owner if run.provider == "self" else (self.shared.owner if run.provider == "admin" else None),
                "measurementFresh": fresh}

    def watching(self) -> bool:
        return any(r.hub.count() for r in self.runs.values())


def reap(shared: SharedSession, private: PrivateSessions, park_seconds: int):
    """Closes simulations that nobody has watched for a while."""
    if shared.run is not None and shared.hub.count() == 0 and shared.hub.idle_for() > park_seconds:
        log.info("Shared demo parked: nobody watched for %ss.", park_seconds)
        shared.stop()
    for owner, run in list(private.runs.items()):
        if run.hub.count() == 0 and run.hub.idle_for() > park_seconds:
            log.info("Private simulation of %s closed after %ss without a viewer.", owner, park_seconds)
            private.stop(owner)
