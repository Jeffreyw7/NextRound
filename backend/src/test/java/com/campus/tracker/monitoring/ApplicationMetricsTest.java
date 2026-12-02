package com.campus.tracker.monitoring;

import com.campus.tracker.auth.abuse.*;
import com.campus.tracker.auth.reset.*;
import com.campus.tracker.mail.*;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.*;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class ApplicationMetricsTest {
    @Test void admissionCountersTrackRejectionAndIdempotentRelease() {
        var capacity=new RecoveryCapacity();
        var login=new AuthWorkLimiter(2);
        var registry=new SimpleMeterRegistry();
        new ApplicationMetrics(capacity,login,mock(PasswordResetRequestWorker.class),
                mock(ResetMaintenance.class),mock(EmailOutboxWorker.class),true,true).bindTo(registry);
        var ingress=new ArrayList<RecoveryCapacity.Permit>();
        var database=new ArrayList<RecoveryCapacity.Permit>();
        for (int i=0;i<4;i++) ingress.add(capacity.ingress());
        for (int i=0;i<6;i++) database.add(capacity.database());
        var first=login.tryAcquire();
        var second=login.tryAcquire();
        try {
            assertThatThrownBy(capacity::ingress).isInstanceOf(AuthThrottleException.class);
            assertThatThrownBy(capacity::database).isInstanceOf(AuthThrottleException.class);
            assertThat(login.tryAcquire()).isNull();
            for (String pool:List.of("recovery_ingress","recovery_database","login")) {
                assertThat(registry.get("campus.permits.active").tag("pool",pool).gauge().value())
                        .isEqualTo(registry.get("campus.permits.max").tag("pool",pool).gauge().value());
                assertThat(registry.get("campus.permit.rejections").tag("pool",pool).functionCounter().count()).isEqualTo(1);
            }
        } finally {
            ingress.forEach(RecoveryCapacity.Permit::close);
            database.forEach(RecoveryCapacity.Permit::close);
            first.close();second.close();
            first.close();ingress.get(0).close();database.get(0).close();
        }
        for (String pool:List.of("recovery_ingress","recovery_database","login"))
            assertThat(registry.get("campus.permits.active").tag("pool",pool).gauge().value()).isZero();
    }

    @Test void mailFailureReleasesBothPermitsAndUpdatesHealth() throws Exception {
        var jdbc=mock(JdbcTemplate.class);
        var clock=mock(Clock.class);
        var entered=new CountDownLatch(2);
        var release=new CountDownLatch(1);
        when(clock.instant()).thenAnswer(invocation->{
            entered.countDown();
            assertThat(release.await(5,TimeUnit.SECONDS)).isTrue();
            throw new IllegalStateException("synthetic database clock failure");
        });
        var mail=new EmailOutboxWorker(jdbc,mock(PlatformTransactionManager.class),mock(OutboxCrypto.class),
                mock(EmailSender.class),clock);
        var tasks=Executors.newFixedThreadPool(2);
        try {
            Future<?> first=tasks.submit(mail::deliverPending);
            Future<?> second=tasks.submit(mail::deliverPending);
            try {
                assertThat(entered.await(5,TimeUnit.SECONDS)).isTrue();
                assertThat(mail.active()).isEqualTo(2);
                mail.deliverPending();
                assertThat(mail.rejected()).isEqualTo(1);
            } finally { release.countDown(); }
            assertThatThrownBy(()->first.get(5,TimeUnit.SECONDS)).isInstanceOf(ExecutionException.class);
            assertThatThrownBy(()->second.get(5,TimeUnit.SECONDS)).isInstanceOf(ExecutionException.class);
        } finally { tasks.shutdownNow(); }
        assertThat(mail.active()).isZero();
        assertThat(mail.healthy()).isFalse();
    }

    @Test void recoveryFailureReleasesWorkerAndDatabasePermits() {
        var jdbc=mock(JdbcTemplate.class);
        var clock=mock(Clock.class);
        var capacity=new RecoveryCapacity();
        var control=new ResetControl(jdbc);
        when(jdbc.queryForObject(anyString(),eq(Boolean.class))).thenThrow(new IllegalStateException("synthetic unavailable control"));
        var worker=new PasswordResetRequestWorker(jdbc,new DatabaseTime(jdbc,clock),control,capacity,
                null,null,null,null,mock(PlatformTransactionManager.class));
        worker.processPending();
        assertThat(worker.active()).isZero();
        assertThat(capacity.databaseActive()).isZero();
        assertThat(worker.healthy()).isFalse();
    }
}
