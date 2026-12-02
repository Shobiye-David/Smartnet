"""Saving runs. Rows are collected in memory and written in batches every few seconds, so a slow or sleeping
database never delays the live simulation."""
from __future__ import annotations
import logging
import threading

from psycopg2.extras import execute_values

from .db import Db

log = logging.getLogger("smartnet.telemetry")
LEVELS = ["Low", "Medium", "High"]
FLUSH_EVERY = 3.0
MAX_BUFFER = 5000       # if the database stays away for a long time, drop the oldest rows rather than grow forever
MIN_KEPT_TICKS = 10     # runs shorter than this (someone opened the page and left) are not worth keeping


class Telemetry:
    def __init__(self, db: Db, enabled: bool = True, full: bool = False):
        self.db, self.enabled, self.full = db, enabled, full
        self._static = False
        self._lock = threading.Lock()
        self._rows: dict[str, list] = {k: [] for k in ("metrics", "routes", "traffic", "preds", "allocs")}
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # ---- lifecycle -------------------------------------------------------------------------------
    def start(self):
        self._thread = threading.Thread(target=self._flusher, name="telemetry-flush", daemon=True)
        self._thread.start()

    def stop(self):
        self._stop.set()
        try:
            self.flush()
        except Exception:  # noqa: BLE001
            log.warning("Could not save the last readings on shutdown.")

    def _flusher(self):
        while not self._stop.wait(FLUSH_EVERY):
            try:
                self.flush()
            except Exception as e:  # noqa: BLE001
                log.warning("Saving readings failed, will retry: %s", e)

    # ---- static data and runs --------------------------------------------------------------------
    def ensure_static(self, topology: dict):
        """Copies nodes, links and flows into the database once (the run tables refer to them)."""
        if self._static:
            return

        def go(c):
            for n in topology["nodes"]:
                c.execute("INSERT INTO network_nodes (id,name,kind,x,y,z) VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                          (n["id"], n["name"], n["kind"], n["x"], n["y"], n["z"]))
            for l in topology["links"]:
                c.execute("INSERT INTO network_links (id,node_a,node_b,capacity_mbps,base_latency_ms) VALUES (%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                          (l["id"], l["a"], l["b"], l["capacity"], l["base_latency"]))
            for f in topology["flows"]:
                c.execute("INSERT INTO traffic_flows (id,src_node,dst_node,app,priority,base_demand_mbps) VALUES (%s,%s,%s,%s,%s,%s) ON CONFLICT DO NOTHING",
                          (f["id"], f["src"], f["dst"], f["app"], f["priority"], f["base_demand"]))
        self.db.run(go)
        self._static = True

    def create_run(self, scenario: str, mode: str, source: str, seed: int, model: str) -> int:
        return self.db.run(lambda c: (c.execute(
            "INSERT INTO simulation_runs (scenario,mode,demand_source,seed,model_name) VALUES (%s,%s,%s,%s,%s) RETURNING id",
            (scenario, mode, source, seed, model)), c.fetchone()[0])[1])

    def finish_run(self, run_id: int, ticks: int):
        self.flush()
        if ticks < MIN_KEPT_TICKS:
            self.delete_run(run_id)
            return
        self.db.execute(
            "UPDATE simulation_runs SET ticks=%s, ended_at=now(), "
            "avg_delay_ms=(SELECT AVG(delay_ms) FROM run_metrics WHERE run_id=%s), "
            "avg_loss_pct=(SELECT AVG(packet_loss_pct) FROM run_metrics WHERE run_id=%s), "
            "avg_throughput_mbps=(SELECT AVG(throughput_mbps) FROM run_metrics WHERE run_id=%s), "
            "avg_jammed_roads=(SELECT AVG(congested_links) FROM run_metrics WHERE run_id=%s), "
            "avg_priority_delivered_pct=(SELECT AVG(priority_delivered_pct) FROM run_metrics WHERE run_id=%s) "
            "WHERE id=%s", (ticks, run_id, run_id, run_id, run_id, run_id, run_id))

    def close_orphans(self):
        """A run that was live when Render put the service to sleep (or restarted it) never got an end time."""
        rows = self.db.query("SELECT r.id, COALESCE((SELECT MAX(m.tick)+1 FROM run_metrics m WHERE m.run_id=r.id),0) AS ticks "
                             "FROM simulation_runs r WHERE r.ended_at IS NULL")
        for r in rows:
            self.finish_run(r["id"], int(r["ticks"]))
        if rows:
            log.info("Closed %d run(s) left open by the previous shutdown.", len(rows))

    def log(self, run_id: int | None, level: str, message: str):
        try:
            self.db.execute("INSERT INTO system_logs (run_id,level,message) VALUES (%s,%s,%s)", (run_id, level, message))
        except Exception as e:  # noqa: BLE001
            log.warning("Could not write a log line: %s", e)

    # ---- ticks (buffered) ------------------------------------------------------------------------
    def add_tick(self, run_id: int, model: str, snap: dict):
        tick, mode, m = snap["tick"], snap["mode"], snap["metrics"]
        metrics = (run_id, tick, m["throughput_mbps"], m["delay_ms"], m["packet_loss_pct"], m["congested_links"],
                   m["avg_utilization_pct"], m["fairness_jain"], m["priority_delivered_pct"])
        routes = [(run_id, tick, c["flow"], mode, list(c["path"]), c["reason"])
                  for c in snap.get("route_changes", []) if c.get("path")]
        traffic = preds = allocs = []
        if self.full:
            traffic = [(run_id, tick, l["id"], l["load_ratio"], l["utilization_pct"], l["queue_len"], l["latency_ms"],
                        l["packet_loss_pct"], l["throughput_mbps"], l["available_bw"], l["congestion"]) for l in snap["links"]]
            preds = []
            for l in snap["links"]:
                p = (l["p_low"], l["p_medium"], l["p_high"])
                best = 2 if p[2] >= p[1] and p[2] >= p[0] else (1 if p[1] >= p[0] else 0)
                preds.append((run_id, tick, l["id"], model, p[0], p[1], p[2], LEVELS[best]))
            allocs = [(run_id, tick, f["id"], f["demand"], f["allocated"], "active") for f in snap["flows"]]
        with self._lock:
            for key, rows in (("metrics", [metrics]), ("routes", routes), ("traffic", traffic), ("preds", preds), ("allocs", allocs)):
                buf = self._rows[key]
                buf.extend(rows)
                if len(buf) > MAX_BUFFER:
                    del buf[:len(buf) - MAX_BUFFER]

    def flush(self):
        with self._lock:
            take = {k: v[:] for k, v in self._rows.items() if v}
            for k in take:
                self._rows[k].clear()
        if not take:
            return

        def go(c):
            if "traffic" in take:
                execute_values(c, "INSERT INTO traffic_records (run_id,tick,link_id,load_ratio,utilization_pct,queue_len,latency_ms,"
                                  "packet_loss_pct,throughput_mbps,available_bw,congestion_level) VALUES %s", take["traffic"])
            if "preds" in take:
                execute_values(c, "INSERT INTO predictions (run_id,tick,link_id,model_name,p_low,p_medium,p_high,predicted_level) VALUES %s", take["preds"])
            if "allocs" in take:
                execute_values(c, "INSERT INTO resource_allocations (run_id,tick,flow_id,demanded_mbps,allocated_mbps,status) VALUES %s", take["allocs"])
            if "routes" in take:
                execute_values(c, "INSERT INTO routing_decisions (run_id,tick,flow_id,mode,path,reason) VALUES %s", take["routes"])
            if "metrics" in take:
                execute_values(c, "INSERT INTO run_metrics (run_id,tick,throughput_mbps,delay_ms,packet_loss_pct,congested_links,"
                                  "avg_utilization_pct,fairness_jain,priority_delivered_pct) VALUES %s ON CONFLICT DO NOTHING", take["metrics"])
        try:
            self.db.run(go)
        except Exception:
            with self._lock:        # put the rows back (oldest first) so the next flush tries again
                for k, v in take.items():
                    self._rows[k][:0] = v
                    if len(self._rows[k]) > MAX_BUFFER:
                        del self._rows[k][:len(self._rows[k]) - MAX_BUFFER]
            raise

    # ---- reading (run history) -------------------------------------------------------------------
    def runs(self):
        return self.db.query(
            "SELECT r.id, r.scenario, r.mode, r.demand_source, r.seed, r.ticks, r.model_name, r.started_at, r.ended_at, "
            "EXTRACT(EPOCH FROM (COALESCE(r.ended_at, now()) - r.started_at)) AS duration_seconds, "
            "COALESCE(r.avg_delay_ms, m.delay_ms) AS avg_delay_ms, "
            "COALESCE(r.avg_loss_pct, m.packet_loss_pct) AS avg_loss_pct, "
            "COALESCE(r.avg_throughput_mbps, m.throughput_mbps) AS avg_throughput_mbps, "
            "COALESCE(r.avg_jammed_roads, m.congested_links) AS avg_jammed_roads, "
            "COALESCE(r.avg_priority_delivered_pct, m.priority_delivered_pct) AS avg_priority_delivered_pct "
            "FROM simulation_runs r LEFT JOIN (SELECT run_id, AVG(delay_ms) AS delay_ms, AVG(packet_loss_pct) AS packet_loss_pct, "
            "AVG(throughput_mbps) AS throughput_mbps, AVG(congested_links) AS congested_links, "
            "AVG(priority_delivered_pct) AS priority_delivered_pct FROM run_metrics GROUP BY run_id) m ON m.run_id=r.id "
            "ORDER BY r.started_at DESC, r.id DESC LIMIT 50")

    def run_metrics(self, run_id: int):
        return self.db.query("SELECT tick, throughput_mbps, delay_ms, packet_loss_pct, congested_links, avg_utilization_pct, "
                             "fairness_jain, priority_delivered_pct FROM run_metrics WHERE run_id=%s ORDER BY tick", (run_id,))

    def delete_run(self, run_id: int) -> int:
        return self.db.execute("DELETE FROM simulation_runs WHERE id=%s", (run_id,))
