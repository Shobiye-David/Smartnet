"""SmartNet network simulator.

One `step()` = one second of network time. The same seed always produces the same
traffic demand, regardless of routing mode, so Normal vs SmartNet is a fair comparison.

Modes
  normal   : static shortest-path (lowest base latency), proportional sharing when a link is full
  smartnet : path cost grows with ML-predicted congestion + load already placed this tick,
             and full links serve high-priority traffic first (resource sharing)
"""
from __future__ import annotations
import math
import numpy as np

from .topology import Topology, Flow, INF, default_network
from .scenarios import Scenario, Event, get_scenarios
from .predictor import HeuristicPredictor, FEATURES, CLASSES
from .demand import SyntheticSource

BUFFER = 300.0      # router buffer, packets
ALPHA = 6.0         # how strongly predicted risk inflates a link's routing cost
SWITCH_GAIN = 0.85  # only reroute if the new path is at least 15% cheaper (avoids flapping)
RISK_SMOOTH = 0.7   # weight of old risk in the moving average (damps route oscillation)


def congestion_label(rho: float, loss: float, queue: float, failed: bool) -> int:
    if failed or rho >= 0.95 or loss > 1.0 or queue > 120:
        return 2
    if rho >= 0.75 or queue > 40:
        return 1
    return 0


class Simulation:
    def __init__(self, topo: Topology | None = None, flows: list[Flow] | None = None,
                 scenario: Scenario | str = "normal", mode: str = "normal",
                 seed: int = 42, predictor=None, source=None):
        if topo is None:
            topo, flows = default_network()
        self.topo, self.flows = topo, flows or []
        self.scenario = get_scenarios()[scenario] if isinstance(scenario, str) else scenario
        assert mode in ("normal", "smartnet")
        self.mode, self.seed = mode, seed
        self.predictor = predictor or HeuristicPredictor()
        self.source = source or SyntheticSource()
        self.events: list[Event] = list(self.scenario.events)
        self.tick = 0
        nL, nF = len(topo.links), len(self.flows)
        rng = np.random.default_rng(seed)
        self.flow_phase = rng.uniform(0, 2 * math.pi, nF)
        self.link_phase = rng.uniform(0, 2 * math.pi, nL)
        self.cap = np.array([l.capacity for l in topo.links], dtype=float)
        self.base_lat = np.array([l.base_latency for l in topo.links], dtype=float)
        self.queue = np.zeros(nL)
        self.prev_rho = np.zeros(nL)
        self.features: np.ndarray | None = None
        self.risk_ema = np.zeros(nL)
        self.paths: dict[int, list[int] | None] = {f.id: None for f in self.flows}

    # ---- presenter / live controls -------------------------------------------------
    def inject_surge(self, multiplier: float = 2.4, duration: int = 120):
        self.events.append(Event("surge", self.tick, self.tick + duration, multiplier))

    def fail_link(self, link_name: str, duration: int = 120):
        self.events.append(Event("failure", self.tick, self.tick + duration, target=link_name))

    def clear_events(self):
        self.events.clear()

    # ---- conditions at time t ------------------------------------------------------
    def _conditions(self, t: int):
        nF, nL = len(self.flows), len(self.topo.links)
        mult = np.full(nF, self.scenario.base_multiplier)
        failed = np.zeros(nL, dtype=bool)
        capfac = np.ones(nL)
        for e in self.events:
            if not (e.start <= t < e.end):
                continue
            if e.kind == "surge":
                ramp = min(1.0, (t - e.start + 1) / max(e.ramp, 1))
                factor = 1 + (e.value - 1) * ramp
                for f in self.flows:
                    if f.priority >= 2:
                        mult[f.id] *= factor
            elif e.kind == "failure":
                failed[self.topo.link_by_name[e.target].id] = True
        if self.scenario.fluctuate:
            capfac = 1 - 0.35 * (0.5 + 0.5 * np.sin(2 * math.pi * t / 90 + self.link_phase))
        return mult, capfac, failed

    # ---- routing -------------------------------------------------------------------
    def _route(self, demand, cap_eff, failed, probs):
        nL = len(self.topo.links)
        changes = []
        if self.mode == "normal":
            cost = [INF if failed[i] else float(self.base_lat[i]) for i in range(nL)]
            for f in self.flows:
                new = self.topo.shortest_path(f.src, f.dst, cost)
                if new != self.paths[f.id]:
                    changes.append((f.id, new, "shortest path"))
                self.paths[f.id] = new
            return changes
        raw_risk = 0.5 * probs[:, 1] + probs[:, 2]
        self.risk_ema = RISK_SMOOTH * self.risk_ema + (1 - RISK_SMOOTH) * raw_risk
        risk = self.risk_ema
        placed = np.zeros(nL)  # load already assigned this tick (resource-aware routing)
        for f in sorted(self.flows, key=lambda x: x.priority):
            d = demand[f.id]
            cost = []
            for i in range(nL):
                if failed[i] or cap_eff[i] <= 0:
                    cost.append(INF)
                    continue
                proj = (placed[i] + d) / cap_eff[i]
                cost.append(self.base_lat[i] * (1 + ALPHA * risk[i]) * (1 + 8 * max(0.0, proj - 0.65)))
            new = self.topo.shortest_path(f.src, f.dst, cost)
            cur = self.paths[f.id]
            chosen, reason = new, "predicted-congestion aware"
            if cur is not None and new is not None and all(cost[i] != INF for i in cur):
                if sum(cost[i] for i in new) >= SWITCH_GAIN * sum(cost[i] for i in cur):
                    chosen, reason = cur, "kept"
            if chosen != cur:
                changes.append((f.id, chosen, reason))
            self.paths[f.id] = chosen
            for i in chosen or []:
                placed[i] += d
        return changes

    # ---- one tick ------------------------------------------------------------------
    def step(self) -> dict:
        t = self.tick
        nL, nF = len(self.topo.links), len(self.flows)
        rng = np.random.default_rng([self.seed, t])
        noise_d, noise_lat, noise_loss = rng.normal(0, 1, nF), rng.normal(0, 1, nL), rng.random(nL)
        mult, capfac, failed = self._conditions(t)
        cap_eff = np.where(failed, 0.0, self.cap * capfac)

        base = np.array([f.base_demand for f in self.flows])
        shape = self.source.shape(t, noise_d, self.flow_phase)
        demand = np.maximum(0.0, base * shape * mult)

        probs = (self.predictor.predict(self.features) if self.features is not None
                 else np.tile([1.0, 0.0, 0.0], (nL, 1)))
        changes = self._route(demand, cap_eff, failed, probs)

        offered = np.zeros(nL)
        offered_p = np.zeros((3, nL))
        for f in self.flows:
            for i in self.paths[f.id] or []:
                offered[i] += demand[f.id]
                offered_p[f.priority - 1, i] += demand[f.id]

        factor = np.ones((3, nL))
        for i in range(nL):
            c, o = cap_eff[i], offered_p[:, i]
            if c <= 0:
                factor[:, i] = 0.0
            elif o.sum() <= c:
                continue
            elif self.mode == "normal":
                factor[:, i] = c / o.sum()          # everyone suffers equally
            else:                                   # strict priority, 10% floor for bulk
                reserve = min(0.10 * c, o[2])
                rem = c - reserve
                for p in (0, 1):
                    g = min(o[p], rem)
                    factor[p, i] = g / o[p] if o[p] > 0 else 1.0
                    rem -= g
                g3 = min(o[2], rem + reserve)
                factor[2, i] = g3 / o[2] if o[2] > 0 else 1.0

        carried = np.minimum(offered, cap_eff)
        rho = np.where(cap_eff > 0, offered / np.maximum(cap_eff, 1e-9), 2.0)
        loss = np.where(offered > 0, (offered - carried) / np.maximum(offered, 1e-9) * 100, 0.0)
        loss = np.clip(loss + np.where(rho > 0.6, 0.15 * noise_loss, 0.0), 0, 100)
        for i in range(nL):
            if rho[i] < 1:
                self.queue[i] = max(self.queue[i] * 0.6, 30 * rho[i] ** 4)
            else:
                self.queue[i] = min(BUFFER, self.queue[i] + (offered[i] - cap_eff[i]) * 0.8 + 30)
        latency = self.base_lat + self.queue * 0.12 + 0.3 * np.abs(noise_lat)
        avail = np.maximum(cap_eff - offered, 0.0)
        util = np.where(cap_eff > 0, carried / np.maximum(cap_eff, 1e-9), 0.0)
        delta = rho - self.prev_rho
        labels = np.array([congestion_label(rho[i], loss[i], self.queue[i], bool(failed[i]))
                           for i in range(nL)])
        flows_on = np.zeros(nL, dtype=int)
        for f in self.flows:
            for i in self.paths[f.id] or []:
                flows_on[i] += 1

        # what the predictor will see next tick
        self.features = np.stack([np.minimum(rho, 3.0), util, self.queue, latency,
                                  loss, avail, delta, cap_eff], axis=1)
        self.prev_rho = rho.copy()

        # ---- flows & metrics
        flow_out, tot_dem, tot_del, delay_w = [], 0.0, 0.0, 0.0
        fracs = []
        for f in self.flows:
            path = self.paths[f.id]
            if path is None:
                frac, delay = 0.0, None
            else:
                frac = min(factor[f.priority - 1, i] for i in path)
                delay = float(sum(latency[i] for i in path))
            got = demand[f.id] * frac
            tot_dem += demand[f.id]
            tot_del += got
            if delay is not None:
                delay_w += delay * demand[f.id]
            fracs.append(frac)
            flow_out.append({"id": f.id, "app": f.app, "priority": f.priority,
                             "src": self.topo.nodes[f.src].name, "dst": self.topo.nodes[f.dst].name,
                             "path_links": path, "demand": float(demand[f.id]),
                             "base_demand": float(f.base_demand),
                             "allocated": float(got), "delivered_pct": float(frac * 100),
                             "delay_ms": delay})
        fr = np.array(fracs)
        jain = float(fr.sum() ** 2 / (len(fr) * (fr ** 2).sum())) if (fr ** 2).sum() > 0 else 1.0
        hp = [o for o in flow_out if o["priority"] == 1]
        metrics = {
            "throughput_mbps": float(tot_del),
            "demand_mbps": float(tot_dem),
            "delay_ms": float(delay_w / tot_dem) if tot_dem > 0 else 0.0,
            "packet_loss_pct": float((1 - tot_del / tot_dem) * 100) if tot_dem > 0 else 0.0,
            "congested_links": int((labels == 2).sum()),
            "avg_utilization_pct": float(util[cap_eff > 0].mean() * 100) if (cap_eff > 0).any() else 0.0,
            "fairness_jain": jain,
            "priority_delivered_pct": float(np.mean([o["delivered_pct"] for o in hp])) if hp else 100.0,
        }
        link_out = [{"id": i, "name": self.topo.link_name(i), "status": "failed" if failed[i] else "active",
                     "capacity": float(cap_eff[i]), "load_ratio": float(rho[i]),
                     "utilization_pct": float(util[i] * 100), "queue_len": float(self.queue[i]),
                     "latency_ms": float(latency[i]), "packet_loss_pct": float(loss[i]),
                     "throughput_mbps": float(carried[i]), "available_bw": float(avail[i]),
                     "load_delta": float(delta[i]), "flows_on_link": int(flows_on[i]),
                     "congestion": CLASSES[labels[i]], "label": int(labels[i]),
                     "p_low": float(probs[i, 0]), "p_medium": float(probs[i, 1]),
                     "p_high": float(probs[i, 2])} for i in range(nL)]
        self.tick += 1
        return {"tick": t, "mode": self.mode, "scenario": self.scenario.name, "source": self.source.name,
                "metrics": metrics, "links": link_out, "flows": flow_out,
                "route_changes": [{"flow": fid, "path": p, "reason": r} for fid, p, r in changes]}
