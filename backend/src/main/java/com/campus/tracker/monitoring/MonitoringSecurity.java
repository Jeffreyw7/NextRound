package com.campus.tracker.monitoring;

import com.campus.tracker.config.OriginKeyFilter;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.context.SecurityContextHolderFilter;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration(proxyBeanMethods = false)
public class MonitoringSecurity {
    @Bean
    @Order(Ordered.HIGHEST_PRECEDENCE)
    SecurityFilterChain monitoringSecurityFilterChain(HttpSecurity http,
            @Value("${campus.monitoring.token:}") String token,
            @Value("${STAGING_ORIGIN_KEY:#{null}}") String originKey) throws Exception {
        http.securityMatcher("/actuator", "/actuator/**")
                .securityContext(context -> context.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .requestCache(cache -> cache.disable())
                .csrf(csrf -> csrf.disable())
                .formLogin(form -> form.disable())
                .httpBasic(basic -> basic.disable())
                .logout(logout -> logout.disable())
                .addFilterBefore(new TokenFilter(token), SecurityContextHolderFilter.class)
                .authorizeHttpRequests(auth -> auth.anyRequest().permitAll());
        if (originKey != null) http.addFilterBefore(new OriginKeyFilter(originKey), TokenFilter.class);
        return http.build();
    }

    static final class TokenFilter extends OncePerRequestFilter {
        private final byte[] expected;
        TokenFilter(String token) {
            if (!token.isBlank() && !token.matches("[A-Za-z0-9_-]{43,128}"))
                throw new IllegalArgumentException("Monitoring token must contain 43 to 128 URL-safe characters.");
            expected = token.isBlank() ? null : ("Bearer " + token).getBytes(StandardCharsets.US_ASCII);
        }
        @Override protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                FilterChain chain) throws IOException, ServletException {
            response.setHeader("Cache-Control", "no-store");
            String path = request.getRequestURI().substring(request.getContextPath().length());
            if (expected == null || !"GET".equals(request.getMethod()) || !"/actuator/prometheus".equals(path)) {
                response.setStatus(404);
                return;
            }
            var headers = Collections.list(request.getHeaders("Authorization"));
            if (headers.size() != 1 || !MessageDigest.isEqual(expected,
                    headers.get(0).getBytes(StandardCharsets.UTF_8))) {
                response.setStatus(401);
                response.setHeader("WWW-Authenticate", "Bearer");
                return;
            }
            chain.doFilter(request, response);
        }
    }
}
