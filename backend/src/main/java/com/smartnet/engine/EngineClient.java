package com.smartnet.engine;

import com.fasterxml.jackson.databind.JsonNode;
import com.smartnet.config.SmartNetProps;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

/** Thin REST client for the Python engine service (simulator + ML model). */
@Component
public class EngineClient {
    private final RestClient http;
    private final RestClient compareHttp;

    public EngineClient(SmartNetProps props) {
        this.http = client(props, 10000);
        this.compareHttp = client(props, 60000);
    }

    private static RestClient client(SmartNetProps props, int readTimeout) {
        SimpleClientHttpRequestFactory f = new SimpleClientHttpRequestFactory();
        f.setConnectTimeout(5000);
        f.setReadTimeout(readTimeout);
        return RestClient.builder().baseUrl(props.engineUrl()).requestFactory(f).build();
    }

    public JsonNode get(String path) {
        return http.get().uri(path).retrieve().body(JsonNode.class);
    }

    public JsonNode post(String path, Object body) {
        return http.post().uri(path).contentType(MediaType.APPLICATION_JSON).body(body).retrieve().body(JsonNode.class);
    }

    public JsonNode compare(Object body) {
        return compareHttp.post().uri("/compare").contentType(MediaType.APPLICATION_JSON).body(body).retrieve().body(JsonNode.class);
    }

    public void delete(String path) {
        http.delete().uri(path).retrieve().toBodilessEntity();
    }
}
