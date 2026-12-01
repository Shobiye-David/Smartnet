package com.smartnet.auth;

import com.smartnet.security.JwtService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.web.bind.annotation.*;

import java.util.Map;
import java.nio.charset.StandardCharsets;

@RestController
@RequestMapping("/api/auth")
public class AuthController {
    public record LoginRequest(String username, String password) {}
    public record NewUserRequest(String username, String password, String role) {}

    private final UserRepository users;
    private final PasswordEncoder encoder;
    private final JwtService jwt;

    public AuthController(UserRepository users, PasswordEncoder encoder, JwtService jwt) {
        this.users = users;
        this.encoder = encoder;
        this.jwt = jwt;
    }

    private Map<String, Object> tokenFor(User u) {
        return Map.of("token", jwt.create(u.getUsername(), u.getRole()),
                "username", u.getUsername(), "role", u.getRole());
    }

    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody LoginRequest req) {
        return users.findByUsername(req.username())
                .filter(u -> encoder.matches(req.password(), u.getPasswordHash()))
                .<ResponseEntity<?>>map(u -> ResponseEntity.ok(tokenFor(u)))
                .orElseGet(() -> ResponseEntity.status(HttpStatus.UNAUTHORIZED)
                        .body(Map.of("error", "Invalid username or password")));
    }

    /** Public self-service registration always creates a viewer, never an admin. */
    @PostMapping("/register")
    public ResponseEntity<?> register(@RequestBody LoginRequest req) {
        String username = req.username() == null ? "" : req.username().trim();
        if (!username.matches("[A-Za-z0-9._-]{3,50}")) {
            return ResponseEntity.badRequest().body(Map.of("error", "Username must be 3–50 characters and use only letters, numbers, dot, dash or underscore."));
        }
        if (req.password() == null || req.password().length() < 8 || req.password().getBytes(StandardCharsets.UTF_8).length > 72) {
            return ResponseEntity.badRequest().body(Map.of("error", "Password must be at least 8 characters and no longer than 72 bytes."));
        }
        if (users.existsByUsername(username)) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", "That username is already taken."));
        }
        try {
            User user = users.save(new User(username, encoder.encode(req.password()), "viewer"));
            return ResponseEntity.status(HttpStatus.CREATED).body(tokenFor(user));
        } catch (DataIntegrityViolationException e) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", "That username is already taken."));
        }
    }

    @GetMapping("/me")
    public Map<String, Object> me(Authentication auth) {
        return Map.of("username", auth.getName(),
                "roles", auth.getAuthorities().stream().map(Object::toString).toList());
    }

    @PostMapping("/users")
    public ResponseEntity<?> create(@RequestBody NewUserRequest req) {
        String role = "admin".equalsIgnoreCase(req.role()) ? "admin" : "viewer";
        if (req.username() == null || req.username().isBlank() || req.password() == null || req.password().length() < 6) {
            return ResponseEntity.badRequest().body(Map.of("error", "Username required and password needs 6+ characters"));
        }
        if (users.existsByUsername(req.username())) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", "Username already exists"));
        }
        User u = users.save(new User(req.username(), encoder.encode(req.password()), role));
        return ResponseEntity.status(HttpStatus.CREATED).body(Map.of("id", u.getId(), "username", u.getUsername(), "role", role));
    }
}
