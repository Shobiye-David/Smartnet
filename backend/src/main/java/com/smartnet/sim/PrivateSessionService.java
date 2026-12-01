package com.smartnet.sim;

import com.fasterxml.jackson.databind.JsonNode;
import com.smartnet.engine.EngineClient;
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
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

/** One isolated, in-memory simulation per authenticated user. */
@Service
public class PrivateSessionService {
    private static final Logger log = LoggerFactory.getLogger(PrivateSessionService.class);
    private static final int MAX_PRIVATE_SESSIONS = 19; // reserve one engine slot for the shared demo

    private final EngineClient engine;
    private final SessionService sharedSession;
    private final Map<String, PrivateRun> runs = new ConcurrentHashMap<>();
    private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(4);

    public PrivateSessionService(EngineClient engine, SessionService sharedSession) {
        this.engine = engine;
        this.sharedSession = sharedSession;
    }

    public synchronized Map<String, Object> start(String owner, String scenario, String mode, int seed, String source) {
        stop(owner);
        if (runs.size() >= MAX_PRIVATE_SESSIONS) throw new IllegalStateException("Private simulations are full. Stop an unused simulation and try again.");
        String measurementProvider = "admin".equals(source) ? "admin" : "live".equals(source) ? "self" : "synthetic";
        String engineSource = "synthetic".equals(source) ? "synthetic" : "live";
        Map<String, Object> adminSample = "admin".equals(measurementProvider) ? sharedSession.currentAdminMeasurement() : null;
        if ("admin".equals(measurementProvider) && adminSample == null) {
            throw new IllegalStateException("The shared admin connection has no fresh reading. Choose your live connection or synthetic traffic.");
        }
        JsonNode created = engine.post("/sessions", Map.of("scenario", scenario, "mode", mode, "seed", seed, "source", engineSource));
        String model = engine.get("/health").path("model").asText("unknown");
        String engineSessionId = created.path("session_id").asText();
        if (adminSample != null) engine.post("/sessions/" + engineSessionId + "/live", adminSample);
        PrivateRun run = new PrivateRun(owner, engineSessionId, scenario, mode, engineSource, measurementProvider, model);
        runs.put(owner, run);
        resume(run);
        return state(run);
    }

    public Map<String, Object> state(String owner) {
        PrivateRun run = runs.get(owner);
        return run == null ? emptyState() : state(run);
    }

    public SseEmitter subscribe(String owner) {
        PrivateRun run = require(owner);
        SseEmitter emitter = new SseEmitter(0L);
        run.emitters.add(emitter);
        emitter.onCompletion(() -> run.emitters.remove(emitter));
        emitter.onTimeout(() -> run.emitters.remove(emitter));
        emitter.onError(e -> run.emitters.remove(emitter));
        JsonNode last = run.lastSnapshot;
        if (last != null) send(run, emitter, last);
        return emitter;
    }

    public synchronized Map<String, Object> stop(String owner) {
        PrivateRun run = runs.remove(owner);
        if (run != null) close(run);
        return emptyState();
    }

    public Map<String, Object> mode(String owner, String mode) {
        PrivateRun run = require(owner);
        synchronized (run) {
            engine.post("/sessions/" + run.engineSessionId + "/mode", Map.of("mode", mode));
            run.mode = mode;
            return state(run);
        }
    }

    public Map<String, Object> surge(String owner, double multiplier, int duration) {
        PrivateRun run = require(owner);
        engine.post("/sessions/" + run.engineSessionId + "/events", Map.of("type", "surge", "multiplier", multiplier, "duration", duration));
        return state(run);
    }

    public Map<String, Object> failLink(String owner, String link, int duration) {
        PrivateRun run = require(owner);
        engine.post("/sessions/" + run.engineSessionId + "/events", Map.of("type", "fail", "link", link, "duration", duration));
        return state(run);
    }

    public Map<String, Object> clearEvents(String owner) {
        PrivateRun run = require(owner);
        engine.post("/sessions/" + run.engineSessionId + "/events", Map.of("type", "clear"));
        return state(run);
    }

    public Map<String, Object> pause(String owner) {
        PrivateRun run = require(owner);
        synchronized (run) {
            run.running = false;
            if (run.loop != null) run.loop.cancel(false);
            return state(run);
        }
    }

    public Map<String, Object> resume(String owner) {
        PrivateRun run = require(owner);
        synchronized (run) {
            resume(run);
            return state(run);
        }
    }

    public void updateLiveSample(String owner, double mbps, Double rttMs) {
        PrivateRun run = require(owner);
        if (!"self".equals(run.measurementProvider)) throw new IllegalStateException("This private simulation is not using your live connection.");
        Map<String, Object> sample = new LinkedHashMap<>();
        sample.put("mbps", Math.max(0.01, Math.min(500.0, mbps)));
        if (rttMs != null && Double.isFinite(rttMs)) sample.put("rtt_ms", Math.max(0.0, Math.min(10000.0, rttMs)));
        engine.post("/sessions/" + run.engineSessionId + "/live", sample);
        run.lastSelfSampleAt = Instant.now();
    }

    private PrivateRun require(String owner) {
        PrivateRun run = runs.get(owner);
        if (run == null) throw new IllegalStateException("No private simulation is active. Start one first.");
        return run;
    }

    private void resume(PrivateRun run) {
        synchronized (run) {
            if (run.running) return;
            run.running = true;
            run.loop = scheduler.scheduleAtFixedRate(() -> tick(run), 0, 1000, TimeUnit.MILLISECONDS);
        }
    }

    private void tick(PrivateRun run) {
        synchronized (run) {
            if (!run.running || runs.get(run.owner) != run) return;
            try {
                if ("admin".equals(run.measurementProvider)) {
                    Map<String, Object> adminSample = sharedSession.currentAdminMeasurement();
                    if (adminSample != null) engine.post("/sessions/" + run.engineSessionId + "/live", adminSample);
                }
                JsonNode snapshot = engine.post("/sessions/" + run.engineSessionId + "/step", Map.of("n", 1)).get(0);
                run.lastSnapshot = snapshot;
                run.ticks++;
                for (SseEmitter emitter : run.emitters) send(run, emitter, snapshot);
            } catch (Exception e) {
                log.error("Private simulation tick failed for {}: {}", run.owner, e.getMessage());
            }
        }
    }

    private void send(PrivateRun run, SseEmitter emitter, JsonNode snapshot) {
        try {
            emitter.send(SseEmitter.event().name("tick").data(snapshot, MediaType.APPLICATION_JSON));
        } catch (IOException | IllegalStateException e) {
            run.emitters.remove(emitter);
        }
    }

    private void close(PrivateRun run) {
        synchronized (run) {
            run.running = false;
            if (run.loop != null) run.loop.cancel(false);
            try { engine.delete("/sessions/" + run.engineSessionId); }
            catch (Exception e) { log.warn("Private engine session already gone: {}", e.getMessage()); }
            for (SseEmitter emitter : run.emitters) emitter.complete();
            run.emitters.clear();
        }
    }

    private Map<String, Object> state(PrivateRun run) {
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("active", runs.get(run.owner) == run);
        state.put("running", run.running);
        state.put("mode", run.mode);
        state.put("scenario", run.scenario);
        state.put("source", run.source);
        state.put("measurementProvider", run.measurementProvider);
        state.put("tick", run.ticks);
        state.put("model", run.model);
        state.put("measurementOwner", "self".equals(run.measurementProvider) ? run.owner : "admin".equals(run.measurementProvider) ? sharedSession.state().get("measurementOwner") : null);
        state.put("measurementFresh", "admin".equals(run.measurementProvider) ? sharedSession.hasFreshAdminMeasurement()
                : "self".equals(run.measurementProvider) && run.lastSelfSampleAt != null
                && run.lastSelfSampleAt.isAfter(Instant.now().minus(25, ChronoUnit.SECONDS)));
        return state;
    }

    private Map<String, Object> emptyState() {
        return Map.of("active", false, "running", false, "mode", "normal", "scenario", "normal", "source", "synthetic", "tick", 0, "model", "unknown");
    }

    @PreDestroy
    void shutdown() {
        for (PrivateRun run : runs.values()) close(run);
        runs.clear();
        scheduler.shutdownNow();
    }

    private static final class PrivateRun {
        final String owner;
        final String engineSessionId;
        final String scenario;
        final String source;
        final String model;
        final CopyOnWriteArrayList<SseEmitter> emitters = new CopyOnWriteArrayList<>();
        volatile String mode;
        volatile boolean running;
        volatile int ticks;
        volatile JsonNode lastSnapshot;
        volatile ScheduledFuture<?> loop;
        volatile Instant lastSelfSampleAt;
        final String measurementProvider;

        PrivateRun(String owner, String engineSessionId, String scenario, String mode, String source, String measurementProvider, String model) {
            this.owner = owner;
            this.engineSessionId = engineSessionId;
            this.scenario = scenario;
            this.mode = mode;
            this.source = source;
            this.measurementProvider = measurementProvider;
            this.model = model;
        }
    }
}
