package com.smartnet.sim;

import com.smartnet.engine.EngineClient;
import com.smartnet.telemetry.TelemetryRepository;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class SimulationControllerRunTest {
    @Test
    void deletesExistingRun() {
        TelemetryRepository telemetry = mock(TelemetryRepository.class);
        when(telemetry.deleteRun(17)).thenReturn(1);
        var controller = new SimulationController(mock(SessionService.class), mock(PrivateSessionService.class), mock(EngineClient.class), telemetry);

        assertEquals(HttpStatus.NO_CONTENT, controller.deleteRun(17).getStatusCode());
    }

    @Test
    void reportsMissingRunOnDelete() {
        TelemetryRepository telemetry = mock(TelemetryRepository.class);
        when(telemetry.deleteRun(99)).thenReturn(0);
        var controller = new SimulationController(mock(SessionService.class), mock(PrivateSessionService.class), mock(EngineClient.class), telemetry);

        assertEquals(HttpStatus.NOT_FOUND, controller.deleteRun(99).getStatusCode());
    }
}
