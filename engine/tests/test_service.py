from fastapi.testclient import TestClient
from service.app import app

c = TestClient(app)


def test_health_and_topology():
    assert c.get("/health").json()["status"] == "ok"
    t = c.get("/topology").json()
    assert len(t["nodes"]) == 10 and len(t["links"]) == 14
    assert len(t["flows"]) == 11


def test_model_results_endpoint_shape():
    result = c.get("/model").json()
    assert {"best", "results", "confusion_matrix", "classes"} <= result.keys()
    assert len([row for row in result["results"] if "not a model" not in row["model"]]) == 6


def test_session_flow_and_controls():
    sid = c.post("/sessions", json={"scenario": "normal", "mode": "normal"}).json()["session_id"]
    for _ in range(3):
        c.post(f"/sessions/{sid}/step", json={"n": 5})
    base = c.post(f"/sessions/{sid}/step", json={"n": 1}).json()[0]["metrics"]["demand_mbps"]
    assert c.post(f"/sessions/{sid}/events", json={"type": "surge", "multiplier": 3, "duration": 60}).json()["ok"]
    after = c.post(f"/sessions/{sid}/step", json={"n": 20}).json()[-1]
    assert after["metrics"]["demand_mbps"] > base * 1.3
    assert c.post(f"/sessions/{sid}/mode", json={"mode": "smartnet"}).json()["mode"] == "smartnet"
    assert c.post(f"/sessions/{sid}/step", json={"n": 1}).json()[0]["mode"] == "smartnet"
    assert c.post(f"/sessions/{sid}/events", json={"type": "fail", "link": "NOPE"}).status_code == 422
    assert c.delete(f"/sessions/{sid}").json()["closed"]


def test_compare_and_predict():
    r = c.post("/compare", json={"scenario": "surge", "ticks": 300}).json()
    assert r["smartnet"]["average"]["packet_loss_pct"] < r["normal"]["average"]["packet_loss_pct"]
    for side in ("normal", "smartnet"):
        result = r[side]
        assert len(result["frames"]) == len(result["series"]) == 300
        assert "packet_loss_pct" in result["peak"]
        frame = result["frames"][100]
        assert {"tick", "metrics", "links", "flows"} <= frame.keys()
        assert {"capacity", "queue_len", "throughput_mbps", "packet_loss_pct"} <= frame["links"][0].keys()
        assert {"demand", "allocated", "base_demand"} <= frame["flows"][0].keys()
    p = c.post("/predict", json={"features": [[1.2, 1, 150, 30, 5, 0, 0.1, 400]]}).json()
    assert p["predicted"] == ["High"]
    assert c.post("/predict", json={"features": [[1, 2]]}).status_code == 422


def test_live_session():
    sid = c.post("/sessions", json={"scenario": "normal", "source": "live"}).json()["session_id"]
    assert c.post(f"/sessions/{sid}/live", json={"mbps": 50, "rtt_ms": 20}).json()["ok"]
    s = c.post(f"/sessions/{sid}/step", json={"n": 1}).json()[0]
    assert s["live"]["mbps"] > 0 and len(s["flows"]) == 12
    c.delete(f"/sessions/{sid}")
