"""One place to build a Simulation with the right topology, demand source and predictor."""
from __future__ import annotations
import os
from .engine import Simulation
from .topology import default_network
from .demand import SyntheticSource, TraceSource, LiveSource
from .predictor import load_predictor

import glob
TRACE_DIR = os.path.join(os.path.dirname(__file__), "..", "data", "traces")


def list_traces() -> list[str]:
    """Real traces (mawi*, caida*) win over the generated stand-in."""
    files = sorted(glob.glob(os.path.join(TRACE_DIR, "*.csv")))
    real = [f for f in files if os.path.basename(f).lower().startswith(("mawi", "caida"))]
    return real or files


def is_standin(path: str) -> bool:
    return os.path.basename(path).lower().startswith("sample")
DEFAULT_MODEL = os.path.join(os.path.dirname(__file__), "..", "models", "smartnet_model.joblib")


def default_model_path():
    return DEFAULT_MODEL if os.path.exists(DEFAULT_MODEL) else None


def make_simulation(scenario="surge", mode="smartnet", seed=42, source="synthetic",
                    model="auto", trace_path=None):
    topo, flows = default_network(live=(source == "live"))
    if source == "trace":
        src = TraceSource.from_csv(trace_path or list_traces()[0])
    elif source == "live":
        f = flows[-1]
        src = LiveSource(f.id, f.base_demand)
    else:
        src = SyntheticSource()
    predictor = load_predictor(default_model_path() if model == "auto" else model)
    return Simulation(topo, flows, scenario, mode, seed, predictor, src)
