-- SmartNet database schema (paper Sec 3.16 step ii, Figure 3.5)
-- Runs automatically the first time the PostgreSQL container starts.

CREATE TABLE IF NOT EXISTS users (
    id            SERIAL PRIMARY KEY,
    username      VARCHAR(50)  NOT NULL UNIQUE,
    email         VARCHAR(120) UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(10)  NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin', 'viewer')),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS network_nodes (
    id    INT PRIMARY KEY,
    name  VARCHAR(30) NOT NULL UNIQUE,
    kind  VARCHAR(15) NOT NULL CHECK (kind IN ('gateway', 'core', 'dist', 'access', 'server')),
    x     REAL NOT NULL,
    y     REAL NOT NULL,
    z     REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS network_links (
    id              INT PRIMARY KEY,
    node_a          INT NOT NULL REFERENCES network_nodes(id),
    node_b          INT NOT NULL REFERENCES network_nodes(id),
    capacity_mbps   REAL NOT NULL CHECK (capacity_mbps > 0),
    base_latency_ms REAL NOT NULL CHECK (base_latency_ms >= 0),
    status          VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'failed'))
);

CREATE TABLE IF NOT EXISTS traffic_flows (
    id               INT PRIMARY KEY,
    src_node         INT NOT NULL REFERENCES network_nodes(id),
    dst_node         INT NOT NULL REFERENCES network_nodes(id),
    app              VARCHAR(40) NOT NULL,
    priority         SMALLINT NOT NULL CHECK (priority BETWEEN 1 AND 3),
    base_demand_mbps REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS simulation_runs (
    id            SERIAL PRIMARY KEY,
    scenario      VARCHAR(30) NOT NULL,
    mode          VARCHAR(10) NOT NULL CHECK (mode IN ('normal', 'smartnet')),
    demand_source VARCHAR(10) NOT NULL DEFAULT 'synthetic' CHECK (demand_source IN ('synthetic', 'trace', 'live')),
    seed          INT NOT NULL,
    ticks         INT NOT NULL DEFAULT 0,
    model_name    VARCHAR(60),
    started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at      TIMESTAMPTZ,
    avg_delay_ms  REAL,
    avg_loss_pct  REAL,
    avg_throughput_mbps REAL,
    avg_jammed_roads REAL,
    avg_priority_delivered_pct REAL
);
ALTER TABLE simulation_runs ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;
ALTER TABLE simulation_runs ADD COLUMN IF NOT EXISTS avg_delay_ms REAL;
ALTER TABLE simulation_runs ADD COLUMN IF NOT EXISTS avg_loss_pct REAL;
ALTER TABLE simulation_runs ADD COLUMN IF NOT EXISTS avg_throughput_mbps REAL;
ALTER TABLE simulation_runs ADD COLUMN IF NOT EXISTS avg_jammed_roads REAL;
ALTER TABLE simulation_runs ADD COLUMN IF NOT EXISTS avg_priority_delivered_pct REAL;

CREATE TABLE IF NOT EXISTS traffic_records (
    id               BIGSERIAL PRIMARY KEY,
    run_id           INT NOT NULL REFERENCES simulation_runs(id) ON DELETE CASCADE,
    tick             INT NOT NULL,
    link_id          INT NOT NULL REFERENCES network_links(id),
    load_ratio       REAL NOT NULL,
    utilization_pct  REAL NOT NULL,
    queue_len        REAL NOT NULL,
    latency_ms       REAL NOT NULL,
    packet_loss_pct  REAL NOT NULL,
    throughput_mbps  REAL NOT NULL,
    available_bw     REAL NOT NULL,
    congestion_level VARCHAR(6) NOT NULL CHECK (congestion_level IN ('Low', 'Medium', 'High'))
);
CREATE INDEX IF NOT EXISTS idx_traffic_run_tick ON traffic_records (run_id, tick);
CREATE INDEX IF NOT EXISTS idx_traffic_link     ON traffic_records (link_id);

CREATE TABLE IF NOT EXISTS predictions (
    id              BIGSERIAL PRIMARY KEY,
    run_id          INT NOT NULL REFERENCES simulation_runs(id) ON DELETE CASCADE,
    tick            INT NOT NULL,
    link_id         INT NOT NULL REFERENCES network_links(id),
    model_name      VARCHAR(60) NOT NULL,
    p_low           REAL NOT NULL,
    p_medium        REAL NOT NULL,
    p_high          REAL NOT NULL,
    predicted_level VARCHAR(6) NOT NULL CHECK (predicted_level IN ('Low', 'Medium', 'High')),
    latency_ms      REAL            -- prediction latency, Eq. 3.9
);
CREATE INDEX IF NOT EXISTS idx_pred_run_tick ON predictions (run_id, tick);

CREATE TABLE IF NOT EXISTS routing_decisions (
    id       BIGSERIAL PRIMARY KEY,
    run_id   INT NOT NULL REFERENCES simulation_runs(id) ON DELETE CASCADE,
    tick     INT NOT NULL,
    flow_id  INT NOT NULL REFERENCES traffic_flows(id),
    mode     VARCHAR(10) NOT NULL,
    path     INT[] NOT NULL,        -- ordered link ids
    reason   VARCHAR(40)
);
CREATE INDEX IF NOT EXISTS idx_route_run_tick ON routing_decisions (run_id, tick);

CREATE TABLE IF NOT EXISTS resource_allocations (
    id             BIGSERIAL PRIMARY KEY,
    run_id         INT NOT NULL REFERENCES simulation_runs(id) ON DELETE CASCADE,
    tick           INT NOT NULL,
    flow_id        INT NOT NULL REFERENCES traffic_flows(id),
    demanded_mbps  REAL NOT NULL,
    allocated_mbps REAL NOT NULL,
    status         VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'released'))
);
CREATE INDEX IF NOT EXISTS idx_alloc_run_tick ON resource_allocations (run_id, tick);

CREATE TABLE IF NOT EXISTS run_metrics (          -- one row per tick: what the dashboard plots
    run_id                 INT NOT NULL REFERENCES simulation_runs(id) ON DELETE CASCADE,
    tick                   INT NOT NULL,
    throughput_mbps        REAL NOT NULL,
    delay_ms               REAL NOT NULL,
    packet_loss_pct        REAL NOT NULL,
    congested_links        INT  NOT NULL,
    avg_utilization_pct    REAL NOT NULL,
    fairness_jain          REAL NOT NULL,
    priority_delivered_pct REAL NOT NULL,
    PRIMARY KEY (run_id, tick)
);

CREATE TABLE IF NOT EXISTS system_logs (
    id         BIGSERIAL PRIMARY KEY,
    run_id     INT REFERENCES simulation_runs(id) ON DELETE SET NULL,
    level      VARCHAR(8) NOT NULL DEFAULT 'INFO' CHECK (level IN ('INFO', 'WARN', 'ERROR')),
    message    TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
