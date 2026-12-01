package com.smartnet;

import com.smartnet.config.SmartNetProps;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;

@SpringBootApplication
@EnableConfigurationProperties(SmartNetProps.class)
public class SmartNetApplication {
    public static void main(String[] args) {
        SpringApplication.run(SmartNetApplication.class, args);
    }
}
