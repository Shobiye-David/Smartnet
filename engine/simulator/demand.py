"""Where the traffic demand comes from (hybrid, trace-driven simulation).

  synthetic : smooth daily wave + random noise            (always works, no files, no Wi-Fi)
  trace     : replays a real per-second Mbps trace        (MAWI / CAIDA converted by trace_tools.py)
  live      : one flow follows client-side measurements from the admin browser, the rest stay synthetic

The network, routing and resource sharing are still simulated in every case. Only the
*demand* changes, so the paper should call this a hybrid trace-driven simulation."""
from __future__ import annotations
import math, threading
import numpy as np


class SyntheticSource:
    name = "synthetic"

    def shape(self, t: int, noise: np.ndarray, phase: np.ndarray) -> np.ndarray:
        return (1 + 0.12 * np.sin(2 * math.pi * t / 120 + phase)) * (1 + 0.06 * noise)


class TraceSource:
    """Replays a real traffic trace. The trace is rescaled to mean 1 so it shapes the demand
    without changing its average size; each flow reads the trace at its own time offset so flows
    do not all spike together."""
    name = "trace"

    def __init__(self, mbps_series, clip=(0.3, 3.0)):
        s = np.asarray(mbps_series, dtype=float)
        s = s / s.mean()
        self.series = np.clip(s, *clip)

    @classmethod
    def from_csv(cls, path: str):
        import pandas as pd
        return cls(pd.read_csv(path)["mbps"].to_numpy())

    def shape(self, t, noise, phase):
        n = len(self.series)
        offs = (phase / (2 * math.pi) * n).astype(int)
        return self.series[(t + offs) % n] * (1 + 0.03 * noise)


class LiveSource(SyntheticSource):
    """One flow follows measured admin-browser link speed (Mbps x scale). Thread-safe."""
    name = "live"

    def __init__(self, flow_id: int, base_demand: float, scale: float = 4.0):
        self.flow_id, self.base, self.scale = flow_id, base_demand, scale
        self._lock = threading.Lock()
        self.mbps, self.rtt_ms = 0.05, None

    def update(self, mbps: float, rtt_ms: float | None = None):
        with self._lock:
            self.mbps, self.rtt_ms = float(mbps), rtt_ms

    def shape(self, t, noise, phase):
        s = super().shape(t, noise, phase)
        with self._lock:
            s[self.flow_id] = max(0.05, self.mbps * self.scale / self.base)
        return s


