package com.campus.tracker.monitoring;

import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.autoconfigure.actuate.observability.AutoConfigureObservability;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.ActiveProfiles;
import static org.assertj.core.api.Assertions.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={
        "campus.monitoring.token=0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH",
        "STAGING_ORIGIN_KEY=synthetic-staging-origin-key-0123456789",
        "spring.datasource.url=jdbc:h2:mem:monitoring-origin;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "logging.level.root=WARN"})
@ActiveProfiles("test")
@AutoConfigureObservability
class MonitoringOriginHttpTest {
    @LocalServerPort int port;
    private final HttpClient client=HttpClient.newHttpClient();
    private HttpRequest.Builder request() {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/actuator/prometheus"))
                .timeout(Duration.ofSeconds(10)).header("Authorization","Bearer 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH");
    }
    private int status(HttpRequest.Builder request) throws Exception {
        return client.send(request.GET().build(),HttpResponse.BodyHandlers.discarding()).statusCode();
    }
    @Test void monitoringCannotBypassTheConfiguredStagingOrigin() throws Exception {
        assertThat(status(request())).isEqualTo(403);
        assertThat(status(request().header("X-Campus-Origin-Key","incorrect"))).isEqualTo(403);
        assertThat(status(request().header("X-Campus-Origin-Key","synthetic-staging-origin-key-0123456789"))).isEqualTo(200);
        assertThat(status(request().header("X-Campus-Origin-Key","synthetic-staging-origin-key-0123456789")
                .header("X-Campus-Origin-Key","synthetic-staging-origin-key-0123456789"))).isEqualTo(403);
    }
}
