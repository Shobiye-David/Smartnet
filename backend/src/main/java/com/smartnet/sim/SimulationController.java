package com.smartnet.sim;

import com.fasterxml.jackson.databind.JsonNode;
import com.smartnet.engine.EngineClient;
import com.smartnet.telemetry.TelemetryRepository;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.CacheControl;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;
import java.util.Random;
import org.springframework.security.core.Authentication;

@RestController
@RequestMapping("/api")
public class SimulationController {
    public record StartRequest(String scenario, String mode, Integer seed, String source) {}
    public record ModeRequest(String mode) {}
    public record SurgeRequest(Double multiplier, Integer duration) {}
    public record FailRequest(String link, Integer duration) {}
    public record LiveSampleRequest(double mbps, Double rttMs) {}

    private static final byte[] NETWORK_PROBE = new byte[128 * 1024];
    static { new Random(0x534e).nextBytes(NETWORK_PROBE); }

    private final SessionService session;
    private final PrivateSessionService privateSessions;
    private final EngineClient engine;
    private final TelemetryRepository telemetry;

    public SimulationController(SessionService session, PrivateSessionService privateSessions, EngineClient engine, TelemetryRepository telemetry) {
        this.session = session;
        this.privateSessions = privateSessions;
        this.engine = engine;
        this.telemetry = telemetry;
    }

    // ---- read-only: any logged-in user -------------------------------------------------
    @GetMapping("/topology")
    public JsonNode topology() { return engine.get("/topology"); }

    @GetMapping("/scenarios")
    public JsonNode scenarios() { return engine.get("/scenarios"); }

    @GetMapping("/model")
    public JsonNode model() { return engine.get("/model"); }

    @GetMapping("/session/state")
    public Map<String, Object> state() { return session.state(); }

    @GetMapping(value = "/session/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream() { return session.subscribe(); }

    @GetMapping("/private/session/state")
    public Map<String, Object> privateState(Authentication auth) { return privateSessions.state(auth.getName()); }

    @GetMapping(value = "/private/session/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter privateStream(Authentication auth) { return privateSessions.subscribe(auth.getName()); }

    @PostMapping("/compare")
    public JsonNode compare(@RequestBody Map<String, Object> body) { return engine.compare(body); }

    @PostMapping("/predict")
    public JsonNode predict(@RequestBody Map<String, Object> body) { return engine.post("/predict", body); }

    @GetMapping("/runs")
    public List<Map<String, Object>> runs() { return telemetry.runs(); }

    @GetMapping("/runs/{id}/metrics")
    public List<Map<String, Object>> runMetrics(@PathVariable int id) { return telemetry.runMetrics(id); }

    @DeleteMapping("/runs/{id}")
    public ResponseEntity<Void> deleteRun(@PathVariable int id) {
        return telemetry.deleteRun(id) == 0 ? ResponseEntity.notFound().build() : ResponseEntity.noContent().build();
    }

    // ---- controls: ADMIN only (enforced in SecurityConfig) ----------------------------
    @PostMapping("/session/start")
    public Map<String, Object> start(@RequestBody(required = false) StartRequest r, Authentication auth) {
        String scenario = r == null || r.scenario() == null ? "surge" : r.scenario();
        String mode = r == null || r.mode() == null ? "smartnet" : r.mode();
        int seed = r == null || r.seed() == null ? 42 : r.seed();
        String source = r == null || r.source() == null ? "synthetic" : r.source();
        return session.start(scenario, mode, seed, source, auth.getName());
    }

    /** A small same-origin download lets the admin browser measure its own link to SmartNet. */
    @GetMapping(value = "/session/network-probe", produces = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    public ResponseEntity<byte[]> networkProbe() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore().mustRevalidate()).body(NETWORK_PROBE);
    }

    @PostMapping("/session/live-sample")
    public Map<String, Object> liveSample(@RequestBody LiveSampleRequest r, Authentication auth) {
        if (!Double.isFinite(r.mbps()) || r.mbps() < 0 || r.mbps() > 1000
                || (r.rttMs() != null && (!Double.isFinite(r.rttMs()) || r.rttMs() < 0 || r.rttMs() > 10000))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid client network measurement.");
        }
        session.updateLiveSample(auth.getName(), r.mbps(), r.rttMs());
        return Map.of("ok", true);
    }

    @PostMapping("/private/session/start")
    public Map<String, Object> startPrivate(@RequestBody(required = false) StartRequest r, Authentication auth) {
        String scenario = r == null || r.scenario() == null ? "normal" : r.scenario();
        String mode = r == null || r.mode() == null ? "smartnet" : r.mode();
        int seed = r == null || r.seed() == null ? 42 : r.seed();
        String source = r == null || r.source() == null ? "synthetic" : r.source();
        return privateSessions.start(auth.getName(), scenario, mode, seed, source);
    }

    @PostMapping("/private/session/mode")
    public Map<String, Object> privateMode(@RequestBody ModeRequest r, Authentication auth) { return privateSessions.mode(auth.getName(), r.mode()); }

    @PostMapping("/private/session/surge")
    public Map<String, Object> privateSurge(@RequestBody(required = false) SurgeRequest r, Authentication auth) {
        return privateSessions.surge(auth.getName(), r == null || r.multiplier() == null ? 2.4 : r.multiplier(), r == null || r.duration() == null ? 120 : r.duration());
    }

    @PostMapping("/private/session/fail")
    public Map<String, Object> privateFail(@RequestBody(required = false) FailRequest r, Authentication auth) {
        return privateSessions.failLink(auth.getName(), r == null || r.link() == null ? "C2-D2" : r.link(), r == null || r.duration() == null ? 120 : r.duration());
    }

    @PostMapping("/private/session/clear")
    public Map<String, Object> privateClear(Authentication auth) { return privateSessions.clearEvents(auth.getName()); }

    @PostMapping("/private/session/pause")
    public Map<String, Object> privatePause(Authentication auth) { return privateSessions.pause(auth.getName()); }

    @PostMapping("/private/session/resume")
    public Map<String, Object> privateResume(Authentication auth) { return privateSessions.resume(auth.getName()); }

    @PostMapping("/private/session/stop")
    public Map<String, Object> stopPrivate(Authentication auth) { return privateSessions.stop(auth.getName()); }

    @GetMapping(value = "/private/session/network-probe", produces = MediaType.APPLICATION_OCTET_STREAM_VALUE)
    public ResponseEntity<byte[]> privateNetworkProbe() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore().mustRevalidate()).body(NETWORK_PROBE);
    }

    @PostMapping("/private/session/live-sample")
    public Map<String, Object> privateLiveSample(@RequestBody LiveSampleRequest r, Authentication auth) {
        if (!Double.isFinite(r.mbps()) || r.mbps() < 0 || r.mbps() > 1000
                || (r.rttMs() != null && (!Double.isFinite(r.rttMs()) || r.rttMs() < 0 || r.rttMs() > 10000))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid client network measurement.");
        }
        privateSessions.updateLiveSample(auth.getName(), r.mbps(), r.rttMs());
        return Map.of("ok", true);
    }

    @PostMapping("/session/mode")
    public Map<String, Object> mode(@RequestBody ModeRequest r) {
        session.setMode(r.mode());
        return session.state();
    }

    @PostMapping("/session/surge")
    public Map<String, Object> surge(@RequestBody(required = false) SurgeRequest r) {
        session.surge(r == null || r.multiplier() == null ? 2.4 : r.multiplier(),
                r == null || r.duration() == null ? 120 : r.duration());
        return session.state();
    }

    @PostMapping("/session/fail")
    public Map<String, Object> fail(@RequestBody(required = false) FailRequest r) {
        session.failLink(r == null || r.link() == null ? "C2-D2" : r.link(),
                r == null || r.duration() == null ? 120 : r.duration());
        return session.state();
    }

    @PostMapping("/session/clear")
    public Map<String, Object> clear() { session.clearEvents(); return session.state(); }

    @PostMapping("/session/pause")
    public Map<String, Object> pause() { session.pause(); return session.state(); }

    @PostMapping("/session/resume")
    public Map<String, Object> resume() { session.resume(); return session.state(); }

    @PostMapping("/session/stop")
    public Map<String, Object> stop() { session.stop(); return session.state(); }

    @ExceptionHandler(IllegalStateException.class)
    public ResponseEntity<Map<String, String>> notActive(IllegalStateException e) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", e.getMessage()));
    }

    @ExceptionHandler(RestClientResponseException.class)
    public ResponseEntity<Map<String, Object>> engineError(RestClientResponseException e) {
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of(
                "error", "Engine request failed",
                "engineStatus", e.getStatusCode().value(),
                "detail", e.getResponseBodyAsString()));
    }

    @ExceptionHandler(ResourceAccessException.class)
    public ResponseEntity<Map<String, String>> engineUnavailable(ResourceAccessException e) {
        return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("error", "Cannot reach engine"));
    }
}
