"""Run Normal vs SmartNet on identical traffic and print a comparison table.
   python -m simulator.compare --scenario surge --ticks 300
   python -m simulator.compare --all"""
from __future__ import annotations
import argparse
import numpy as np
from .engine import Simulation
from .scenarios import get_scenarios
from .predictor import load_predictor

KEYS = [("delay_ms", "Delay (ms)"), ("packet_loss_pct", "Packet loss (%)"),
        ("throughput_mbps", "Throughput (Mbps)"), ("congested_links", "Congested links"),
        ("fairness_jain", "Fairness (Jain)"), ("priority_delivered_pct", "Priority traffic delivered (%)")]


def run(scenario: str, mode: str, ticks: int, seed: int, predictor=None) -> dict:
    sim = Simulation(scenario=scenario, mode=mode, seed=seed, predictor=predictor)
    rows = [sim.step()["metrics"] for _ in range(ticks)]
    return {k: float(np.mean([r[k] for r in rows])) for k, _ in KEYS}


def compare(scenario: str, ticks: int = 300, seed: int = 42, predictor=None) -> dict:
    a, b = run(scenario, "normal", ticks, seed), run(scenario, "smartnet", ticks, seed, predictor)
    return {"normal": a, "smartnet": b}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", default="surge")
    ap.add_argument("--ticks", type=int, default=300)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--model", default=None, help="path to trained .joblib model")
    ap.add_argument("--all", action="store_true")
    args = ap.parse_args()
    pred = load_predictor(args.model)
    for name in (get_scenarios() if args.all else [args.scenario]):
        r = compare(name, args.ticks, args.seed, pred)
        print(f"\n== {name} ({args.ticks} ticks, seed {args.seed}, predictor: {pred.name}) ==")
        print(f"{'':32}{'Normal':>10}{'SmartNet':>10}")
        for k, label in KEYS:
            print(f"{label:32}{r['normal'][k]:>10.2f}{r['smartnet'][k]:>10.2f}")
