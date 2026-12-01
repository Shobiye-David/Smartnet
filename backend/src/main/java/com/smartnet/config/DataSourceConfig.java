package com.smartnet.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.boot.jdbc.DataSourceBuilder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import javax.sql.DataSource;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.Arrays;
import java.util.stream.Collectors;

/**
 * Lets you paste the connection string exactly as Neon or Supabase shows it:
 *     postgresql://user:password@host/dbname?sslmode=require
 * Java's JDBC driver wants a different shape, so this converts it. It only activates when the
 * DATABASE_URL environment variable is set; otherwise the DB_URL / DB_USER / DB_PASSWORD settings are used.
 */
@Configuration
public class DataSourceConfig {

    @Bean
    @ConditionalOnExpression("!'${DATABASE_URL:}'.isEmpty()")
    DataSource dataSource(@Value("${DATABASE_URL}") String raw) throws URISyntaxException {
        URI u = new URI(raw.trim().replaceFirst("^postgres(ql)?://", "http://"));
        String userInfo = u.getUserInfo() == null ? "" : u.getUserInfo();
        String[] cred = userInfo.split(":", 2);
        int port = u.getPort() == -1 ? 5432 : u.getPort();
        // Neon adds channel_binding=require, which the JDBC driver does not understand: drop it.
        String query = Arrays.stream((u.getQuery() == null ? "" : u.getQuery()).split("&"))
                .filter(p -> !p.isBlank() && !p.startsWith("channel_binding"))
                .collect(Collectors.joining("&"));
        String jdbc = "jdbc:postgresql://" + u.getHost() + ":" + port + u.getPath()
                + (query.isEmpty() ? "" : "?" + query);
        return DataSourceBuilder.create()
                .url(jdbc)
                .username(cred[0])
                .password(cred.length > 1 ? cred[1] : "")
                .build();
    }
}
