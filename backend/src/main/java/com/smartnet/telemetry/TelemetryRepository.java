package com.smartnet.telemetry;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.PreparedStatement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Bulk inserts of simulator output. Plain JDBC batches are used here because a run writes ~40 rows every second. */
@Repository
public class TelemetryRepository {
    private static final String[] LEVELS = {"Low", "Medium", "High"};
    private final JdbcTemplate jdbc;
    private boolean staticSeeded = false;

    public TelemetryRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Copies nodes, links and flows from the engine's topology into PostgreSQL (once). */
    public synchronized void ensureStatic(JsonNode topology) {
        if (staticSeeded) return;
        for (JsonNode n : topology.get("nodes")) {
            jdbc.update("INSERT INTO network_nodes (id,name,kind,x,y,z) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING",
                    n.get("id").asInt(), n.get("name").asText(), n.get("kind").asText(),
                    (float) n.get("x").asDouble(), (float) n.get("y").asDouble(), (float) n.get("z").asDouble());
        }
        for (JsonNode l : topology.get("links")) {
            jdbc.update("INSERT INTO network_links (id,node_a,node_b,capacity_mbps,base_latency_ms) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING",
                    l.get("id").asInt(), l.get("a").asInt(), l.get("b").asInt(),
                    (float) l.get("capacity").asDouble(), (float) l.get("base_latency").asDouble());
        }
        for (JsonNode f : topology.get("flows")) {
            jdbc.update("INSERT INTO traffic_flows (id,src_node,dst_node,app,priority,base_demand_mbps) VALUES (?,?,?,?,?,?) ON CONFLICT DO NOTHING",
                    f.get("id").asInt(), f.get("src").asInt(), f.get("dst").asInt(), f.get("app").asText(),
                    f.get("priority").asInt(), (float) f.get("base_demand").asDouble());
        }
        staticSeeded = true;
    }

    public int createRun(String scenario, String mode, String source, int seed, String model) {
        Integer id = jdbc.queryForObject(
                "INSERT INTO simulation_runs (scenario,mode,demand_source,seed,model_name) VALUES (?,?,?,?,?) RETURNING id",
                Integer.class, scenario, mode, source, seed, model);
        return id == null ? -1 : id;
    }

    public void finishRun(int runId, int ticks) {
        jdbc.update("UPDATE simulation_runs SET ticks=?, ended_at=now(), "
                        + "avg_delay_ms=(SELECT AVG(delay_ms) FROM run_metrics WHERE run_id=?), "
                        + "avg_loss_pct=(SELECT AVG(packet_loss_pct) FROM run_metrics WHERE run_id=?), "
                        + "avg_throughput_mbps=(SELECT AVG(throughput_mbps) FROM run_metrics WHERE run_id=?), "
                        + "avg_jammed_roads=(SELECT AVG(congested_links) FROM run_metrics WHERE run_id=?), "
                        + "avg_priority_delivered_pct=(SELECT AVG(priority_delivered_pct) FROM run_metrics WHERE run_id=?) "
                        + "WHERE id=?", ticks, runId, runId, runId, runId, runId, runId);
    }

    public void log(Integer runId, String level, String message) {
        jdbc.update("INSERT INTO system_logs (run_id,level,message) VALUES (?,?,?)", runId, level, message);
    }

    public void saveTick(int runId, String modelName, JsonNode snap, boolean full) {
        int tick = snap.get("tick").asInt();
        String mode = snap.get("mode").asText();

        if (full) {
            List<Object[]> traffic = new ArrayList<>();
            List<Object[]> preds = new ArrayList<>();
            for (JsonNode l : snap.get("links")) {
                int id = l.get("id").asInt();
                traffic.add(new Object[]{runId, tick, id,
                        f(l, "load_ratio"), f(l, "utilization_pct"), f(l, "queue_len"), f(l, "latency_ms"),
                        f(l, "packet_loss_pct"), f(l, "throughput_mbps"), f(l, "available_bw"),
                        l.get("congestion").asText()});
                double[] p = {l.get("p_low").asDouble(), l.get("p_medium").asDouble(), l.get("p_high").asDouble()};
                int best = p[2] >= p[1] && p[2] >= p[0] ? 2 : (p[1] >= p[0] ? 1 : 0);
                preds.add(new Object[]{runId, tick, id, modelName, (float) p[0], (float) p[1], (float) p[2], LEVELS[best]});
            }
            jdbc.batchUpdate("INSERT INTO traffic_records (run_id,tick,link_id,load_ratio,utilization_pct,queue_len,latency_ms,"
                    + "packet_loss_pct,throughput_mbps,available_bw,congestion_level) VALUES (?,?,?,?,?,?,?,?,?,?,?)", traffic);
            jdbc.batchUpdate("INSERT INTO predictions (run_id,tick,link_id,model_name,p_low,p_medium,p_high,predicted_level) "
                    + "VALUES (?,?,?,?,?,?,?,?)", preds);

            List<Object[]> allocs = new ArrayList<>();
            for (JsonNode fl : snap.get("flows")) {
                allocs.add(new Object[]{runId, tick, fl.get("id").asInt(), f(fl, "demand"), f(fl, "allocated"), "active"});
            }
            jdbc.batchUpdate("INSERT INTO resource_allocations (run_id,tick,flow_id,demanded_mbps,allocated_mbps,status) "
                    + "VALUES (?,?,?,?,?,?)", allocs);

        }

        JsonNode changes = snap.get("route_changes");
        if (changes != null && changes.size() > 0) {
            jdbc.execute((ConnectionCallback<Void>) con -> {
                try (PreparedStatement ps = con.prepareStatement(
                        "INSERT INTO routing_decisions (run_id,tick,flow_id,mode,path,reason) VALUES (?,?,?,?,?,?)")) {
                    int rows = 0;
                    for (JsonNode c : changes) {
                        if (c.get("path") == null || c.get("path").isNull()) continue;
                        Integer[] path = new Integer[c.get("path").size()];
                        for (int i = 0; i < path.length; i++) path[i] = c.get("path").get(i).asInt();
                        ps.setInt(1, runId);
                        ps.setInt(2, tick);
                        ps.setInt(3, c.get("flow").asInt());
                        ps.setString(4, mode);
                        ps.setArray(5, con.createArrayOf("integer", path));
                        ps.setString(6, c.get("reason").asText());
                        ps.addBatch();
                        rows++;
                    }
                    if (rows > 0) ps.executeBatch();
                }
                return null;
            });
        }

        JsonNode m = snap.get("metrics");
        jdbc.update("INSERT INTO run_metrics (run_id,tick,throughput_mbps,delay_ms,packet_loss_pct,congested_links,"
                        + "avg_utilization_pct,fairness_jain,priority_delivered_pct) VALUES (?,?,?,?,?,?,?,?,?) "
                        + "ON CONFLICT DO NOTHING",
                runId, tick, f(m, "throughput_mbps"), f(m, "delay_ms"), f(m, "packet_loss_pct"),
                m.get("congested_links").asInt(), f(m, "avg_utilization_pct"), f(m, "fairness_jain"),
                f(m, "priority_delivered_pct"));
    }

    public List<Map<String, Object>> runs() {
        return jdbc.queryForList("SELECT r.id, r.scenario, r.mode, r.demand_source, r.seed, r.ticks, r.model_name, "
                + "r.started_at, r.ended_at, EXTRACT(EPOCH FROM (COALESCE(r.ended_at, now()) - r.started_at)) AS duration_seconds, "
                + "COALESCE(r.avg_delay_ms, m.delay_ms) AS avg_delay_ms, "
                + "COALESCE(r.avg_loss_pct, m.packet_loss_pct) AS avg_loss_pct, "
                + "COALESCE(r.avg_throughput_mbps, m.throughput_mbps) AS avg_throughput_mbps, "
                + "COALESCE(r.avg_jammed_roads, m.congested_links) AS avg_jammed_roads, "
                + "COALESCE(r.avg_priority_delivered_pct, m.priority_delivered_pct) AS avg_priority_delivered_pct "
                + "FROM simulation_runs r LEFT JOIN (SELECT run_id, AVG(delay_ms) AS delay_ms, "
                + "AVG(packet_loss_pct) AS packet_loss_pct, AVG(throughput_mbps) AS throughput_mbps, "
                + "AVG(congested_links) AS congested_links, AVG(priority_delivered_pct) AS priority_delivered_pct "
                + "FROM run_metrics GROUP BY run_id) m ON m.run_id=r.id ORDER BY r.started_at DESC, r.id DESC LIMIT 50");
    }

    public int deleteRun(int runId) {
        return jdbc.update("DELETE FROM simulation_runs WHERE id=?", runId);
    }

    public List<Map<String, Object>> runMetrics(int runId) {
        return jdbc.queryForList("SELECT tick, throughput_mbps, delay_ms, packet_loss_pct, congested_links, "
                + "avg_utilization_pct, fairness_jain, priority_delivered_pct FROM run_metrics WHERE run_id=? ORDER BY tick", runId);
    }

    private static float f(JsonNode n, String key) {
        JsonNode v = n.get(key);
        return v == null || v.isNull() ? 0f : (float) v.asDouble();
    }
}
