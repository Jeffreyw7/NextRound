package com.campus.tracker.monitoring;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.*;
import static org.assertj.core.api.Assertions.*;

class MonitoringFiltersTest {
    @Test void weakConfiguredTokenFailsWithoutEchoingIt() {
        assertThatThrownBy(()->new MonitoringSecurity.TokenFilter("synthetic-short-secret"))
                .isInstanceOf(IllegalArgumentException.class).hasMessageNotContaining("synthetic-short-secret");
    }
    @Test void uploadsHaveFixedLabelsAndCountOnlyTimeoutResponses() throws Exception {
        var registry=new SimpleMeterRegistry();
        var filter=new UploadTimeoutMetrics().uploadTimeoutFilter(registry).getFilter();
        for (String path:new String[]{"/api/auth/password-reset/request","/api/application-imports/private-uuid/commit"}) {
            var request=new MockHttpServletRequest("POST",path);
            filter.doFilter(request,new MockHttpServletResponse(),(in,out)->((MockHttpServletResponse)out).setStatus(408));
        }
        filter.doFilter(new MockHttpServletRequest("POST","/api/application-imports/preview"),new MockHttpServletResponse(),
                (in,out)->((MockHttpServletResponse)out).setStatus(400));
        assertThat(registry.get("campus.upload.timeouts").tag("area","password_reset").counter().count()).isEqualTo(1);
        assertThat(registry.get("campus.upload.timeouts").tag("area","imports").counter().count()).isEqualTo(1);
        assertThat(registry.getMeters()).hasSize(2);
    }
}
