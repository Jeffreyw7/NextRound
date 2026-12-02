package com.campus.tracker.monitoring;

import com.campus.tracker.auth.abuse.AuthWorkLimiter;
import com.campus.tracker.auth.reset.*;
import com.campus.tracker.mail.EmailOutboxWorker;
import io.micrometer.core.instrument.*;
import io.micrometer.core.instrument.binder.MeterBinder;
import java.util.function.ToDoubleFunction;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

@Component
public class ApplicationMetrics implements MeterBinder {
    private final RecoveryCapacity recovery;
    private final AuthWorkLimiter login;
    private final PasswordResetRequestWorker worker;
    private final ResetMaintenance maintenance;
    private final EmailOutboxWorker mail;
    private final boolean recoveryEnabled;
    private final boolean mailEnabled;

    public ApplicationMetrics(RecoveryCapacity recovery, AuthWorkLimiter login, PasswordResetRequestWorker worker,
            ResetMaintenance maintenance, EmailOutboxWorker mail,
            @Value("${campus.reset.worker-enabled:true}") boolean recoveryEnabled,
            @Value("${campus.mail.worker-enabled:true}") boolean mailEnabled) {
        this.recovery=recovery;this.login=login;this.worker=worker;this.maintenance=maintenance;this.mail=mail;
        this.recoveryEnabled=recoveryEnabled;this.mailEnabled=mailEnabled;
    }
    @Override public void bindTo(MeterRegistry registry) {
        permits(registry,"recovery_ingress",recovery,RecoveryCapacity::ingressActive,4,RecoveryCapacity::ingressRejected);
        permits(registry,"recovery_database",recovery,RecoveryCapacity::databaseActive,6,RecoveryCapacity::databaseRejected);
        permits(registry,"recovery_worker",worker,PasswordResetRequestWorker::active,2,PasswordResetRequestWorker::rejected);
        permits(registry,"login",login,AuthWorkLimiter::active,login.maximumActive(),AuthWorkLimiter::rejected);
        permits(registry,"mail",mail,EmailOutboxWorker::active,2,EmailOutboxWorker::rejected);
        Gauge.builder("campus.background.healthy",worker,w->w.healthy()?1:0).tag("worker","recovery").register(registry);
        Gauge.builder("campus.background.healthy",maintenance,w->w.healthy()?1:0).tag("worker","maintenance").register(registry);
        Gauge.builder("campus.background.healthy",mail,w->w.healthy()?1:0).tag("worker","mail").register(registry);
        Gauge.builder("campus.background.enabled",this,m->m.recoveryEnabled?1:0).tag("worker","recovery").register(registry);
        Gauge.builder("campus.background.enabled",this,m->m.recoveryEnabled?1:0).tag("worker","maintenance").register(registry);
        Gauge.builder("campus.background.enabled",this,m->m.mailEnabled?1:0).tag("worker","mail").register(registry);
    }
    private static <T> void permits(MeterRegistry registry,String pool,T state,ToDoubleFunction<T> active,
            int maximum,ToDoubleFunction<T> rejected) {
        Gauge.builder("campus.permits.active",state,active).tag("pool",pool).register(registry);
        Gauge.builder("campus.permits.max",state,s->maximum).tag("pool",pool).register(registry);
        FunctionCounter.builder("campus.permit.rejections",state,rejected).tag("pool",pool).register(registry);
    }
}
