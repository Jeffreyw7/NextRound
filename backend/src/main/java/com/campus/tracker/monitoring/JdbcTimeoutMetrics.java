package com.campus.tracker.monitoring;

import io.micrometer.core.instrument.*;
import io.micrometer.core.instrument.binder.MeterBinder;
import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.beans.factory.config.BeanPostProcessor;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

@Component
public class JdbcTimeoutMetrics implements BeanPostProcessor, MeterBinder {
    private final AtomicLong timeouts = new AtomicLong();
    private final AtomicLong lockRejections = new AtomicLong();
    @Override public Object postProcessAfterInitialization(Object bean,String name) {
        if (bean instanceof JdbcTemplate jdbc) {
            var original=jdbc.getExceptionTranslator();
            jdbc.setExceptionTranslator((task,sql,failure)->{
                var translated=original.translate(task,sql,failure);
                if (isLockUnavailable(failure)) lockRejections.incrementAndGet();
                else if (translated instanceof QueryTimeoutException || isTimeout(failure)) timeouts.incrementAndGet();
                return translated;
            });
        }
        return bean;
    }
    private static boolean isTimeout(SQLException failure) {
        for (SQLException current=failure;current!=null;current=current.getNextException())
            if (current instanceof SQLTimeoutException) return true;
        return false;
    }
    private static boolean isLockUnavailable(SQLException failure) {
        for (SQLException current=failure;current!=null;current=current.getNextException())
            if ("55P03".equals(current.getSQLState())) return true;
        return false;
    }
    @Override public void bindTo(MeterRegistry registry) {
        FunctionCounter.builder("campus.database.timeouts",timeouts,AtomicLong::doubleValue)
                .tags("source","jdbc","cause","statement_or_cancel").register(registry);
        FunctionCounter.builder("campus.database.timeouts",lockRejections,AtomicLong::doubleValue)
                .tags("source","jdbc","cause","lock_unavailable").register(registry);
    }
}
