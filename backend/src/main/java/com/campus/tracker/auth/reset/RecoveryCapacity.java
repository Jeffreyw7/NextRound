package com.campus.tracker.auth.reset;

import com.campus.tracker.auth.abuse.AuthThrottleException;
import org.springframework.stereotype.Component;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/** Admission never queues unbounded work. Permits are not database connections. */
@Component
public final class RecoveryCapacity {
    private final Semaphore ingress=new Semaphore(4);
    // Mail independently admits two workers. Reserve their two database phases within the total bound of eight.
    private final Semaphore database=new Semaphore(6);
    private final AtomicLong ingressRejected=new AtomicLong();
    private final AtomicLong databaseRejected=new AtomicLong();
    public int ingressActive() { return 4-ingress.availablePermits(); }
    public int databaseActive() { return 6-database.availablePermits(); }
    public long ingressRejected() { return ingressRejected.get(); }
    public long databaseRejected() { return databaseRejected.get(); }
    public Permit ingress() { return acquire(ingress,ingressRejected); }
    public Permit database() { return acquire(database,databaseRejected); }
    private Permit acquire(Semaphore permits,AtomicLong rejected) {
        if (!permits.tryAcquire()) { rejected.incrementAndGet();throw new AuthThrottleException(1); }
        return new Permit(permits);
    }
    public static final class Permit implements AutoCloseable {
        private final Semaphore permits;
        private final AtomicBoolean closed=new AtomicBoolean();
        private Permit(Semaphore permits) { this.permits=permits; }
        public void close() { if (closed.compareAndSet(false,true)) permits.release(); }
    }
}
