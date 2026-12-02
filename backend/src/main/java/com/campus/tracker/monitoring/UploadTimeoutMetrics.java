package com.campus.tracker.monitoring;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.Ordered;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration(proxyBeanMethods = false)
public class UploadTimeoutMetrics {
    @Bean FilterRegistrationBean<OncePerRequestFilter> uploadTimeoutFilter(MeterRegistry registry) {
        Counter reset=Counter.builder("campus.upload.timeouts").tag("area","password_reset").register(registry);
        Counter imports=Counter.builder("campus.upload.timeouts").tag("area","imports").register(registry);
        var filter=new OncePerRequestFilter() {
            @Override protected void doFilterInternal(HttpServletRequest request,HttpServletResponse response,
                    FilterChain chain) throws IOException,ServletException {
                try { chain.doFilter(request,response); }
                finally {
                    if (response.getStatus()==408) {
                        String path=request.getRequestURI().substring(request.getContextPath().length());
                        if (path.startsWith("/api/auth/password-reset/")) reset.increment();
                        else if (path.startsWith("/api/application-imports/")) imports.increment();
                    }
                }
            }
        };
        var registration=new FilterRegistrationBean<OncePerRequestFilter>(filter);
        registration.setOrder(Ordered.HIGHEST_PRECEDENCE+2);
        return registration;
    }
}
