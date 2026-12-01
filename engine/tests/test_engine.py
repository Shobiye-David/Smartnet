import numpy as np
from simulator.engine import Simulation
from simulator.compare import run


def test_same_seed_same_demand_in_both_modes():
    a, b = Simulation(scenario="surge", mode="normal"), Simulation(scenario="surge", mode="smartnet")
    for _ in range(50):
        da = [f["demand"] for f in a.step()["flows"]]
        db = [f["demand"] for f in b.step()["flows"]]
        assert np.allclose(da, db)


def test_failed_link_is_avoided():
    sim = Simulation(scenario="failure", mode="smartnet")
    for _ in range(130):
        s = sim.step()
    failed = [l["id"] for l in s["links"] if l["status"] == "failed"]
    assert failed
    assert all(not set(f["path_links"] or []) & set(failed) for f in s["flows"])


def test_smartnet_beats_normal_under_surge():
    n, s = run("surge", "normal", 300, 42), run("surge", "smartnet", 300, 42)
    assert s["packet_loss_pct"] < n["packet_loss_pct"]
    assert s["delay_ms"] < n["delay_ms"]
    assert s["priority_delivered_pct"] >= n["priority_delivered_pct"]


def test_live_injection():
    sim = Simulation(scenario="normal", mode="normal")
    for _ in range(20):
        sim.step()
    before = sim.step()["metrics"]["demand_mbps"]
    sim.inject_surge(3.0, 100)
    for _ in range(15):
        s = sim.step()
    assert s["metrics"]["demand_mbps"] > before * 1.3


def test_scenario_load_and_capacity_contract():
    normal = Simulation(scenario="normal", mode="normal")
    heavy = Simulation(scenario="heavy", mode="normal")
    surge = Simulation(scenario="surge", mode="normal")
    fluct = Simulation(scenario="fluctuation", mode="normal")
    n, h = normal.step(), heavy.step()
    assert sum(f["demand"] for f in h["flows"]) > sum(f["demand"] for f in n["flows"])
    mult, _, _ = surge._conditions(80)
    assert all(mult[f.id] > 0.9 for f in surge.flows if f.priority >= 2)
    assert all(np.isclose(mult[f.id], 0.9) for f in surge.flows if f.priority < 2)
    m0, c0, _ = fluct._conditions(0)
    m1, c1, _ = fluct._conditions(20)
    assert np.array_equal(m0, m1)
    assert not np.array_equal(c0, c1)


def test_six_scenario_event_contract():
    expected = {"normal": 0.8, "moderate": 1.3, "heavy": 1.9, "fluctuation": 1.2, "failure": 1.1, "surge": 0.9}
    for name, base in expected.items():
        sim = Simulation(scenario=name, mode="smartnet")
        mult, _, failed = sim._conditions(0)
        assert np.allclose(mult, base)
        snap = sim.step()
        assert snap["tick"] == 0 and len(snap["flows"]) > 0 and len(snap["links"]) > 0
        assert np.isfinite(snap["metrics"]["throughput_mbps"])
    surge = Simulation(scenario="surge", mode="smartnet")
    full, _, _ = surge._conditions(89)
    assert all(np.isclose(full[f.id], 0.9 * 2.4) for f in surge.flows if f.priority >= 2)
    assert all(np.isclose(full[f.id], 0.9) for f in surge.flows if f.priority < 2)
