package com.smartnet.sim;

import com.fasterxml.jackson.databind.JsonNode;
import com.smartnet.config.SmartNetProps;
import com.smartnet.engine.EngineClient;
import com.smartnet.telemetry.TelemetryRepository;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/**
 * Runs ONE shared live simulation (the demo). Every second it asks the engine for the next step,
 * saves it to PostgreSQL, and pushes it to every connected browser over Server-Sent Events.
 */
@Service
public class SessionService {
    private static final Logger log = LoggerFactory.getLogger(SessionService.class);

    private final EngineClient engine;
    private final TelemetryRepository telemetry;
    private final SmartNetProps props;
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
    private final CopyOnWriteArrayList<SseEmitter> emitters = new CopyOnWriteArrayList<>();

    private volatile String engineSessionId;
    private volatile Integer runId;
    private volatile String modelName = "unknown";
    private volatile String mode = "smartnet";
    private volatile String scenario = "surge";
    private volatile String source = "synthetic";
    private volatile String measurementOwner;
    private volatile boolean running = false;
    private volatile int ticks = 0;
    private volatile JsonNode lastSnapshot;
    private volatile Double latestLiveMbps;
    private volatile Double latestLiveRttMs;
    private volatile Instant latestLiveAt;
    private ScheduledFuture<?> loop;

    public SessionService(EngineClient engine, TelemetryRepository telemetry, SmartNetProps props) {
        this.engine = engine;
        this.telemetry = telemetry;
        this.props = props;
    }

    public synchronized Map<String, Object> start(String scenario, String mode, int seed, String source, String owner) {
        stop();
        JsonNode created = engine.post("/sessions",
                Map.of("scenario", scenario, "mode", mode, "seed", seed, "source", source));
        this.engineSessionId = created.get("session_id").asText();
        this.scenario = scenario;
        this.mode = mode;
        this.source = source;
        this.measurementOwner = "live".equals(source) ? owner : null;
        this.latestLiveMbps = null;
        this.latestLiveRttMs = null;
        this.latestLiveAt = null;
        this.ticks = 0;
        this.lastSnapshot = null;
        try {
            modelName = engine.get("/health").get("model").asText();
            if (props.persistTelemetry()) {
                telemetry.ensureStatic(engine.get("/topology?live=true"));
                this.runId = telemetry.createRun(scenario, mode, source, seed, modelName);
                telemetry.log(runId, "INFO", "Session started: " + scenario + "/" + mode + "/" + source);
            }
        } catch (Exception e) {
            log.error("Could not prepare database for the run; continuing without saving", e);
            this.runId = null;
        }
        resume();
        return state();
    }

    public synchronized void resume() {
        if (engineSessionId == null || running) return;
        running = true;
        loop = scheduler.scheduleAtFixedRate(this::tick, 0, 1000, TimeUnit.MILLISECONDS);
    }

    public synchronized void pause() {
        running = false;
        if (loop != null) loop.cancel(false);
    }

    public synchronized void stop() {
        pause();
        if (engineSessionId != null) {
            try {
                engine.delete("/sessions/" + engineSessionId);
            } catch (Exception e) {
                log.warn("Engine session already gone: {}", e.getMessage());
            }
            if (runId != null) {
                try {
                    telemetry.finishRun(runId, ticks);
                } catch (Exception e) {
                    log.warn("Could not close run {}", runId);
                }
            }
        }
        engineSessionId = null;
        runId = null;
        measurementOwner = null;
        latestLiveMbps = null;
        latestLiveRttMs = null;
        latestLiveAt = null;
    }

    private void tick() {
        String sid = engineSessionId;
        if (sid == null) return;
        try {
            JsonNode snap = engine.post("/sessions/" + sid + "/step", Map.of("n", 1)).get(0);
            lastSnapshot = snap;
            ticks++;
            Integer rid = runId;
            if (rid != null) {
                try {
                    telemetry.saveTick(rid, modelName, snap, "full".equalsIgnoreCase(props.persistLevel()));
                } catch (Exception e) {
                    log.error("Saving tick failed: {}", e.getMessage());
                }
            }
            broadcast(snap);
        } catch (Exception e) {
            log.error("Tick failed: {}", e.getMessage());
        }
    }

    private void broadcast(JsonNode snap) {
        for (SseEmitter em : emitters) {
            try {
                em.send(SseEmitter.event().name("tick").data(snap, MediaType.APPLICATION_JSON));
            } catch (IOException | IllegalStateException e) {
                emitters.remove(em);
            }
        }
    }

    public SseEmitter subscribe() {
        SseEmitter em = new SseEmitter(0L);
        emitters.add(em);
        em.onCompletion(() -> emitters.remove(em));
        em.onTimeout(() -> emitters.remove(em));
        em.onError(e -> emitters.remove(em));
        JsonNode last = lastSnapshot;
        if (last != null) {
            try {
                em.send(SseEmitter.event().name("tick").data(last, MediaType.APPLICATION_JSON));
            } catch (IOException e) {
                emitters.remove(em);
            }
        }
        return em;
    }

    private void requireSession() {
        if (engineSessionId == null) throw new IllegalStateException("No active session. Call /api/session/start first.");
    }

    public void setMode(String newMode) {
        requireSession();
        engine.post("/sessions/" + engineSessionId + "/mode", Map.of("mode", newMode));
        this.mode = newMode;
        if (runId != null) telemetry.log(runId, "INFO", "Mode switched to " + newMode + " at tick " + ticks);
    }

    public void surge(double multiplier, int duration) {
        requireSession();
        engine.post("/sessions/" + engineSessionId + "/events",
                Map.of("type", "surge", "multiplier", multiplier, "duration", duration));
        if (runId != null) telemetry.log(runId, "WARN", "Traffic surge x" + multiplier + " at tick " + ticks);
    }

    public void failLink(String link, int duration) {
        requireSession();
        engine.post("/sessions/" + engineSessionId + "/events",
                Map.of("type", "fail", "link", link, "duration", duration));
        if (runId != null) telemetry.log(runId, "WARN", "Link " + link + " failed at tick " + ticks);
    }

    public void clearEvents() {
        requireSession();
        engine.post("/sessions/" + engineSessionId + "/events", Map.of("type", "clear"));
    }

    public void updateLiveSample(String username, double mbps, Double rttMs) {
        requireSession();
        if (!"live".equals(source)) throw new IllegalStateException("The active session is not using live traffic.");
        if (measurementOwner == null || !measurementOwner.equals(username)) {
            throw new org.springframework.security.access.AccessDeniedException("Only the admin who started live traffic can send its measurements.");
        }
        Map<String, Object> sample = new LinkedHashMap<>();
        sample.put("mbps", Math.max(0.01, Math.min(500.0, mbps)));
        if (rttMs != null && Double.isFinite(rttMs)) sample.put("rtt_ms", Math.max(0.0, Math.min(10000.0, rttMs)));
        engine.post("/sessions/" + engineSessionId + "/live", sample);
        latestLiveMbps = Math.max(0.01, Math.min(500.0, mbps));
        latestLiveRttMs = rttMs == null ? null : Math.max(0.0, Math.min(10000.0, rttMs));
        latestLiveAt = Instant.now();
    }

    public Map<String, Object> currentAdminMeasurement() {
        if (!hasFreshAdminMeasurement()) return null;
        Map<String, Object> sample = new LinkedHashMap<>();
        sample.put("mbps", latestLiveMbps);
        if (latestLiveRttMs != null) sample.put("rtt_ms", latestLiveRttMs);
        return sample;
    }

    public boolean hasFreshAdminMeasurement() {
        Instant sampledAt = latestLiveAt;
        return engineSessionId != null && "live".equals(source) && measurementOwner != null
                && latestLiveMbps != null && sampledAt != null
                && sampledAt.isAfter(Instant.now().minus(25, ChronoUnit.SECONDS));
    }

    public Map<String, Object> state() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("active", engineSessionId != null);
        m.put("running", running);
        m.put("mode", mode);
        m.put("scenario", scenario);
        m.put("source", source);
        m.put("measurementOwner", measurementOwner);
        m.put("measurementFresh", hasFreshAdminMeasurement());
        m.put("tick", ticks);
        m.put("runId", runId);
        m.put("model", modelName);
        return m;
    }

    @PreDestroy
    void shutdown() {
        stop();
        scheduler.shutdownNow();
    }
}
