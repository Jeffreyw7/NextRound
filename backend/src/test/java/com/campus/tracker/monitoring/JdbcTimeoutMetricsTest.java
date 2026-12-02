package com.campus.tracker.monitoring;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.*;
import javax.sql.DataSource;
import org.junit.jupiter.api.Test;
import org.springframework.dao.*;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class JdbcTimeoutMetricsTest {
    @Test void postgresLockTimeoutAndNowaitFailuresHaveTheirOwnBoundedCause() {
        var jdbc=new JdbcTemplate();
        var original=jdbc.getExceptionTranslator();
        var failure=new SQLException("synthetic localized lock failure","55P03");
        var metrics=new JdbcTimeoutMetrics();
        var registry=new SimpleMeterRegistry();
        metrics.bindTo(registry);
        metrics.postProcessAfterInitialization(jdbc,"jdbc");
        assertThat(jdbc.getExceptionTranslator().translate("query","synthetic statement",failure))
                .isSameAs(original.translate("query","synthetic statement",failure));
        assertThat(registry.get("campus.database.timeouts").tag("cause","lock_unavailable").functionCounter().count()).isEqualTo(1);
        assertThat(registry.get("campus.database.timeouts").tag("cause","statement_or_cancel").functionCounter().count()).isZero();
    }
    @Test void postgresCancellationSqlStateIsCountedWithoutParsingMessages() {
        var jdbc=new JdbcTemplate();
        var metrics=new JdbcTimeoutMetrics();
        var registry=new SimpleMeterRegistry();
        metrics.bindTo(registry);
        metrics.postProcessAfterInitialization(jdbc,"jdbc");
        assertThat(jdbc.getExceptionTranslator().translate("query","synthetic statement",
                new SQLException("synthetic localized message","57014"))).isInstanceOf(QueryTimeoutException.class);
        assertThat(registry.get("campus.database.timeouts").tag("cause","statement_or_cancel").functionCounter().count()).isEqualTo(1);
    }
    @Test void executedStatementTimeoutIsCountedAndStillFailsTheCaller() throws Exception {
        var source=mock(DataSource.class);
        var connection=mock(Connection.class);
        var statement=mock(Statement.class);
        when(source.getConnection()).thenReturn(connection);
        when(connection.createStatement()).thenReturn(statement);
        when(statement.execute("synthetic private statement")).thenThrow(new SQLTimeoutException("synthetic timeout"));
        var jdbc=new JdbcTemplate(source);
        var metrics=new JdbcTimeoutMetrics();
        var registry=new SimpleMeterRegistry();
        metrics.bindTo(registry);
        metrics.postProcessAfterInitialization(jdbc,"jdbc");
        assertThatThrownBy(()->jdbc.execute("synthetic private statement")).isInstanceOf(QueryTimeoutException.class);
        assertThat(registry.get("campus.database.timeouts").tag("cause","statement_or_cancel").functionCounter().count()).isEqualTo(1);
        verify(connection).close();
        verify(statement).close();
    }
    @Test void decoratorCountsOnlyTimeoutsAndPreservesTranslation() {
        var jdbc=new JdbcTemplate();
        var timeout=new QueryTimeoutException("synthetic timeout");
        var other=new DataAccessResourceFailureException("synthetic outage");
        jdbc.setExceptionTranslator((task,sql,failure)->"timeout".equals(failure.getSQLState())?timeout:other);
        var metrics=new JdbcTimeoutMetrics();
        var registry=new SimpleMeterRegistry();
        metrics.bindTo(registry);
        assertThat(metrics.postProcessAfterInitialization(jdbc,"jdbc")).isSameAs(jdbc);
        assertThat(jdbc.getExceptionTranslator().translate("query","sensitive statement",new SQLException("secret","timeout"))).isSameAs(timeout);
        assertThat(jdbc.getExceptionTranslator().translate("query","sensitive statement",new SQLTimeoutException("secret"))).isSameAs(other);
        assertThat(jdbc.getExceptionTranslator().translate("query","sensitive statement",new SQLException("secret"))).isSameAs(other);
        assertThat(registry.get("campus.database.timeouts").tag("cause","statement_or_cancel").functionCounter().count()).isEqualTo(2);
        assertThat(registry.getMeters()).hasSize(2);
        assertThat(registry.getMeters().get(0).getId().getTags()).extracting("key").containsExactly("cause","source");
    }
}
