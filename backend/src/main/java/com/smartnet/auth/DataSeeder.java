package com.smartnet.auth;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;
import com.smartnet.config.SmartNetProps;

import java.nio.charset.StandardCharsets;

/** Applies the .env admin credentials at every backend start. */
@Component
public class DataSeeder implements ApplicationRunner {
    private static final Logger log = LoggerFactory.getLogger(DataSeeder.class);
    private final UserRepository users;
    private final PasswordEncoder encoder;
    private final SmartNetProps props;

    public DataSeeder(UserRepository users, PasswordEncoder encoder, SmartNetProps props) {
        this.users = users;
        this.encoder = encoder;
        this.props = props;
    }

    @Override
    public void run(ApplicationArguments args) {
        String username = props.adminUsername() == null ? "" : props.adminUsername().trim();
        String password = props.adminPassword();
        if (!username.matches("[A-Za-z0-9._-]{3,50}")) {
            throw new IllegalStateException("ADMIN_USERNAME must be 3 to 50 characters using letters, numbers, dots, dashes, or underscores.");
        }
        if (password == null || password.length() < 8 || password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new IllegalStateException("ADMIN_PASSWORD must be at least 8 characters and no longer than 72 UTF-8 bytes.");
        }

        User admin = users.findFirstByRoleOrderByIdAsc("admin").orElse(null);
        User requested = users.findByUsername(username).orElse(null);
        if (requested != null && (admin == null || !requested.getId().equals(admin.getId()))) {
            throw new IllegalStateException("ADMIN_USERNAME is already used by a non-primary account. Choose another username.");
        }
        if (admin == null) {
            admin = new User(username, encoder.encode(password), "admin");
        } else {
            admin.changeCredentials(username, encoder.encode(password));
        }
        users.save(admin);
        log.info("Admin account credentials synchronized from ADMIN_USERNAME and ADMIN_PASSWORD.");
    }
}
