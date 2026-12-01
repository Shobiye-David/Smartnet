"""Traffic scenarios from paper Sec 3.7: normal, moderate congestion, heavy use,
bandwidth fluctuation, link failure (+ a presenter-friendly 'surge')."""
from __future__ import annotations
from dataclasses import dataclass, field


@dataclass
class Event:
    kind: str            # "surge" | "failure"
    start: int
    end: int             # exclusive
    value: float = 1.0   # surge multiplier
    target: str = ""     # link name for failure e.g. "C2-D2"; empty surge = flows with priority >= 2
    ramp: int = 10       # ticks to reach full surge


@dataclass
class Scenario:
    name: str
    description: str
    base_multiplier: float = 1.0
    fluctuate: bool = False
    events: list[Event] = field(default_factory=list)


def get_scenarios() -> dict[str, Scenario]:
    s = [
        Scenario("normal", "Light, steady traffic", 0.8),
        Scenario("moderate", "Moderate congestion", 1.3),
        Scenario("heavy", "Heavy network utilisation", 1.9),
        Scenario("fluctuation", "Bandwidth fluctuates on every link", 1.2, fluctuate=True),
        Scenario("failure", "Hub link C2-D2 fails mid-run", 1.1,
                 events=[Event("failure", 100, 220, target="C2-D2")]),
        Scenario("surge", "Calm, then a big traffic surge", 0.9,
                 events=[Event("surge", 80, 220, value=2.4)]),
    ]
    return {x.name: x for x in s}
