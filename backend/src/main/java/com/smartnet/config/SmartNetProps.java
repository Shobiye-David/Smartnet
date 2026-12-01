package com.smartnet.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "smartnet")
public record SmartNetProps(
        String engineUrl,
        String jwtSecret,
        long jwtExpiryMinutes,
        String adminUsername,
        String adminPassword,
        boolean persistTelemetry,
        String persistLevel,
        String corsOrigins) {
}
