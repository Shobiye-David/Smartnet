"""Save a simulator run into PostgreSQL.
   DATABASE_URL=postgresql://smartnet:smartnet@localhost:5432/smartnet \
   python -m simulator.db_loader --scenario surge --mode smartnet --ticks 300"""
from __future__ import annotations
import argparse, os
import psycopg2
from psycopg2.extras import execute_values
from .engine import Simulation
from .predictor import load_predictor
from .topology import default_network


def seed_static(cur, topo, flows):
    execute_values(cur, "INSERT INTO network_nodes (id,name,kind,x,y,z) VALUES %s ON CONFLICT DO NOTHING",
                   [(n.id, n.name, n.kind, n.x, n.y, n.z) for n in topo.nodes])
    execute_values(cur, "INSERT INTO network_links (id,node_a,node_b,capacity_mbps,base_latency_ms) VALUES %s ON CONFLICT DO NOTHING",
                   [(l.id, l.a, l.b, l.capacity, l.base_latency) for l in topo.links])
    execute_values(cur, "INSERT INTO traffic_flows (id,src_node,dst_node,app,priority,base_demand_mbps) VALUES %s ON CONFLICT DO NOTHING",
                   [(f.id, f.src, f.dst, f.app, f.priority, f.base_demand) for f in flows])


def save_run(conn, scenario, mode, ticks, seed, model=None, demand_source="synthetic") -> int:
    topo, flows = default_network()
    pred = load_predictor(model)
    sim = Simulation(topo, flows, scenario, mode, seed, pred)
    with conn.cursor() as cur:
        seed_static(cur, topo, flows)
        cur.execute("INSERT INTO simulation_runs (scenario,mode,demand_source,seed,ticks,model_name) "
                    "VALUES (%s,%s,%s,%s,%s,%s) RETURNING id", (scenario, mode, demand_source, seed, ticks, pred.name))
        run_id = cur.fetchone()[0]
        tr, pr, rd, al, mt = [], [], [], [], []
        for _ in range(ticks):
            s = sim.step()
            t = s["tick"]
            for l in s["links"]:
                tr.append((run_id, t, l["id"], l["load_ratio"], l["utilization_pct"], l["queue_len"], l["latency_ms"],
                           l["packet_loss_pct"], l["throughput_mbps"], l["available_bw"], l["congestion"]))
                level = ["Low", "Medium", "High"][max(range(3), key=lambda k: (l["p_low"], l["p_medium"], l["p_high"])[k])]
                pr.append((run_id, t, l["id"], pred.name, l["p_low"], l["p_medium"], l["p_high"], level, None))
            for c in s["route_changes"]:
                if c["path"]:
                    rd.append((run_id, t, c["flow"], mode, c["path"], c["reason"]))
            for f in s["flows"]:
                al.append((run_id, t, f["id"], f["demand"], f["allocated"], "active"))
            m = s["metrics"]
            mt.append((run_id, t, m["throughput_mbps"], m["delay_ms"], m["packet_loss_pct"], m["congested_links"],
                       m["avg_utilization_pct"], m["fairness_jain"], m["priority_delivered_pct"]))
        execute_values(cur, "INSERT INTO traffic_records (run_id,tick,link_id,load_ratio,utilization_pct,queue_len,latency_ms,packet_loss_pct,throughput_mbps,available_bw,congestion_level) VALUES %s", tr)
        execute_values(cur, "INSERT INTO predictions (run_id,tick,link_id,model_name,p_low,p_medium,p_high,predicted_level,latency_ms) VALUES %s", pr)
        execute_values(cur, "INSERT INTO routing_decisions (run_id,tick,flow_id,mode,path,reason) VALUES %s", rd)
        execute_values(cur, "INSERT INTO resource_allocations (run_id,tick,flow_id,demanded_mbps,allocated_mbps,status) VALUES %s", al)
        execute_values(cur, "INSERT INTO run_metrics VALUES %s", mt)
        cur.execute("INSERT INTO system_logs (run_id,level,message) VALUES (%s,'INFO',%s)",
                    (run_id, f"Run saved: {scenario}/{mode}, {ticks} ticks"))
    conn.commit()
    return run_id


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", default="surge")
    ap.add_argument("--mode", default="smartnet", choices=["normal", "smartnet"])
    ap.add_argument("--ticks", type=int, default=300)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--model", default=None)
    a = ap.parse_args()
    url = os.environ.get("DATABASE_URL", "postgresql://smartnet:smartnet@localhost:5432/smartnet")
    with psycopg2.connect(url) as conn:
        print("saved run id", save_run(conn, a.scenario, a.mode, a.ticks, a.seed, a.model))
