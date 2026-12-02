package com.campus.tracker.monitoring;

import io.micrometer.core.instrument.MeterRegistry;
import com.campus.tracker.auth.reset.RecoveryCapacity;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.net.http.*;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.actuate.observability.AutoConfigureObservability;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.web.servlet.ServletRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.context.HttpSessionSecurityContextRepository;
import org.springframework.test.context.ActiveProfiles;
import static org.assertj.core.api.Assertions.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={
        "campus.monitoring.token=0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH",
        "spring.datasource.url=jdbc:h2:mem:monitoring-http;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1",
        "logging.level.root=WARN"})
@ActiveProfiles("test")
@AutoConfigureObservability
class MonitoringHttpTest {
    private static final String TOKEN="0123456789abcdefghijklmnopqrstuvwxyzABCDEFGH";
    @LocalServerPort int port;
    @Autowired MeterRegistry registry;
    @Autowired RecoveryCapacity recovery;
    @Autowired ObjectMapper json;
    private final HttpClient client=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+path)).timeout(Duration.ofSeconds(10));
    }
    private HttpResponse<String> send(HttpRequest.Builder request) throws Exception {
        return client.send(request.build(),HttpResponse.BodyHandlers.ofString());
    }
    @Test void scrapeRequiresItsOwnTokenAndDoesNotUseSessionsOrDatabase() throws Exception {
        var session=send(request("/test-monitoring/session").GET());
        String cookie=session.headers().firstValue("set-cookie").orElseThrow().split(";",2)[0];
        for (var attempt:List.of(request("/actuator/prometheus").GET(),
                request("/actuator/prometheus").header("Cookie",cookie).GET(),
                request("/actuator/prometheus").header("Authorization","Bearer incorrect").GET(),
                request("/actuator/prometheus").header("Authorization","Bearer "+TOKEN)
                        .header("Authorization","Bearer "+TOKEN).GET())) {
            assertThat(send(attempt).statusCode()).isEqualTo(401);
        }
        double connections=registry.get("hikaricp.connections.acquire").timer().count();
        var scrape=send(request("/actuator/prometheus").header("Authorization","Bearer "+TOKEN)
                .header("Cookie",cookie).GET());
        assertThat(scrape.statusCode()).isEqualTo(200);
        assertThat(scrape.headers().firstValue("set-cookie")).isEmpty();
        assertThat(scrape.headers().firstValue("cache-control")).contains("no-store");
        assertThat(registry.get("hikaricp.connections.acquire").timer().count()).isEqualTo((long)connections);
        assertThat(scrape.body()).contains("campus_permits_active","campus_permits_max",
                "campus_permit_rejections_total","campus_background_healthy","campus_background_enabled",
                "campus_database_timeouts_total","campus_upload_timeouts_total","hikaricp_connections_active");
        assertThat(scrape.body()).doesNotContain(TOKEN,"synthetic-session-account","jdbc:h2","password=","path=");
    }
    @Test void onlyPrometheusGetIsExposed() throws Exception {
        for (String path:List.of("/actuator","/actuator/health","/actuator/env","/actuator/metrics",
                "/actuator/beans","/actuator/loggers","/actuator/prometheus/")) {
            assertThat(send(request(path).header("Authorization","Bearer "+TOKEN).GET()).statusCode()).isEqualTo(404);
        }
        for (String method:List.of("POST","PUT","PATCH","DELETE","HEAD","OPTIONS")) {
            assertThat(send(request("/actuator/prometheus").header("Authorization","Bearer "+TOKEN)
                    .method(method,HttpRequest.BodyPublishers.noBody())).statusCode()).isEqualTo(404);
        }
    }
    @Test void httpHistogramIncludesErrorAndTimeoutWithoutRawPathOrIdentityLabels() throws Exception {
        send(request("/test-monitoring/status").header("X-Test-Status","500").GET());
        send(request("/test-monitoring/status").header("X-Test-Status","408").GET());
        send(request("/missing-private-6f3acb8e-0e21-4f23-958e-196d17ec287d?email=private@example.test").GET());
        var body=send(request("/actuator/prometheus").header("Authorization","Bearer "+TOKEN).GET()).body();
        assertThat(body).contains("http_server_requests_seconds_bucket","status=\"500\"","status=\"408\"");
        assertThat(body).doesNotContain("6f3acb8e-0e21-4f23-958e-196d17ec287d","private@example.test",
                "127.0.0.1","synthetic-session-account");
    }
    @Test void realUploadTimeoutIncrementsCounterAndReleasesRecoveryPermit() throws Exception {
        var csrf=send(request("/api/auth/csrf").GET());
        String cookie=csrf.headers().firstValue("set-cookie").orElseThrow().split(";",2)[0];
        String token=json.readTree(csrf.body()).get("token").asText();
        var timeouts=registry.get("campus.upload.timeouts").tag("area","password_reset").counter();
        double before=timeouts.count();
        try (var socket=new Socket("127.0.0.1",port)) {
            socket.setSoTimeout(10000);
            String headers="POST /api/auth/password-reset/request HTTP/1.1\r\nHost: localhost\r\nCookie: "+cookie
                    +"\r\nX-CSRF-TOKEN: "+token+"\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{";
            socket.getOutputStream().write(headers.getBytes(StandardCharsets.US_ASCII));
            socket.getOutputStream().flush();
            var reader=new BufferedReader(new InputStreamReader(socket.getInputStream(),StandardCharsets.US_ASCII));
            assertThat(reader.readLine()).contains("408");
        }
        long deadline=System.nanoTime()+1_000_000_000L;
        while (timeouts.count()==before && System.nanoTime()<deadline) Thread.sleep(10);
        assertThat(timeouts.count()).isEqualTo(before+1);
        assertThat(recovery.ingressActive()).isZero();
    }
    @TestConfiguration(proxyBeanMethods=false)
    static class Fixtures {
        @Bean ServletRegistrationBean<HttpServlet> monitoringTestServlet() {
            var servlet=new HttpServlet() {
                @Override protected void doGet(HttpServletRequest request,HttpServletResponse response) throws IOException {
                    if (request.getRequestURI().endsWith("/session")) {
                        var context=SecurityContextHolder.createEmptyContext();
                        context.setAuthentication(UsernamePasswordAuthenticationToken.authenticated(
                                "synthetic-session-account",null,List.of()));
                        new HttpSessionSecurityContextRepository().saveContext(context,request,response);
                        response.setStatus(204);
                    } else response.setStatus(Integer.parseInt(request.getHeader("X-Test-Status")));
                }
            };
            return new ServletRegistrationBean<>(servlet,"/test-monitoring/*");
        }
    }
}
