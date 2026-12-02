package com.campus.tracker.monitoring;

import java.net.URI;
import java.net.http.*;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.autoconfigure.actuate.observability.AutoConfigureObservability;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;
import static org.assertj.core.api.Assertions.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={
        "campus.monitoring.token=",
        "spring.datasource.url=jdbc:h2:mem:monitoring-disabled;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "logging.level.root=WARN"})
@ActiveProfiles("test")
@AutoConfigureObservability
class MonitoringDisabledHttpTest {
    @LocalServerPort int port;
    @Test void absentConfigurationFailsClosedEvenWithBearerHeader() throws Exception {
        var client=HttpClient.newHttpClient();
        for (String token:new String[]{"","Bearer 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH"}) {
            var request=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/actuator/prometheus"))
                    .header("Authorization",token).GET().build();
            assertThat(client.send(request,HttpResponse.BodyHandlers.ofString()).statusCode()).isEqualTo(404);
        }
    }
}
