"""Build the ML training set: one row per (run, tick, link).
   python -m simulator.generate_dataset --seeds 6 --ticks 300

Traffic comes from TWO kinds of source, so the model sees both smooth and real bursty demand:
  synthetic            generated waves + noise
  trace:<file>         every CSV in data/traces/ (real MAWI/CAIDA once you convert them)
Label = congestion level HORIZON ticks in the FUTURE, so the model must genuinely predict."""
from __future__ import annotations
import argparse, os, os.path as op
import pandas as pd
from .factory import make_simulation, list_traces, is_standin
from .scenarios import get_scenarios
from .predictor import FEATURES

HORIZON = 3


def build(seeds: int, ticks: int, traces: list[str]) -> pd.DataFrame:
    sources = [("synthetic", None)] + [(f"trace:{op.basename(t)}", t) for t in traces]
    rows = []
    for src_name, path in sources:
        for scen in get_scenarios():
            for seed in range(seeds):
                for mode in ("normal", "smartnet"):
                    # model=None -> rule-based predictor, so the data never depends on an earlier trained model
                    sim = make_simulation(scen, mode, 1000 + seed, "trace" if path else "synthetic",
                                          model=None, trace_path=path)
                    for _ in range(ticks):
                        snap = sim.step()
                        for l in snap["links"]:
                            rows.append({"demand_source": src_name, "scenario": scen, "mode": mode, "seed": seed,
                                         "tick": snap["tick"], "link_id": l["id"],
                                         "load_ratio": min(l["load_ratio"], 3.0),
                                         "utilization": l["utilization_pct"] / 100,
                                         "queue_len": l["queue_len"], "latency_ms": l["latency_ms"],
                                         "packet_loss": l["packet_loss_pct"], "available_bw": l["available_bw"],
                                         "load_delta": l["load_delta"], "capacity": l["capacity"],
                                         "flows_on_link": l["flows_on_link"], "label_now": l["label"]})
    df = pd.DataFrame(rows)
    keys = ["demand_source", "scenario", "mode", "seed", "link_id"]
    df["label_future"] = df.groupby(keys)["label_now"].shift(-HORIZON)
    df = df.dropna(subset=["label_future"]).copy()
    df["label_future"] = df["label_future"].astype(int)
    return df


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", type=int, default=6)
    ap.add_argument("--ticks", type=int, default=300)
    ap.add_argument("--out", default="data/traffic_dataset.csv")
    ap.add_argument("--trace", action="append", help="trace CSV (repeatable). Default: all in data/traces/")
    ap.add_argument("--synthetic-only", action="store_true", help="ignore all traces; train on generated traffic only")
    a = ap.parse_args()
    traces = [] if a.synthetic_only else (a.trace or list_traces())
    for t in traces:
        print(("WARNING: STAND-IN trace (generated, not real data): " if is_standin(t) else "real trace: ") + t)
    df = build(a.seeds, a.ticks, traces)
    os.makedirs(op.dirname(a.out), exist_ok=True)
    df.to_csv(a.out, index=False)
    print(f"{len(df):,} rows -> {a.out}")
    print((df.groupby("demand_source")["label_future"].value_counts(normalize=True).unstack() * 100).round(1))
