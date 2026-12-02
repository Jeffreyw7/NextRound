\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA audit_archive;
REVOKE ALL ON SCHEMA audit_archive FROM PUBLIC;
CREATE TABLE audit_archive.events (
    source_id varchar(64) NOT NULL,
    id uuid NOT NULL,
    completion_id uuid NOT NULL,
    event_type varchar(40) NOT NULL CHECK (event_type = 'PASSWORD_RESET_COMPLETED'),
    occurred_at timestamptz NOT NULL,
    account_subject varchar(100) NOT NULL,
    correlation_id uuid NOT NULL,
    PRIMARY KEY (source_id,id),
    UNIQUE (source_id,completion_id)
);
CREATE INDEX events_retention ON audit_archive.events(occurred_at);
CREATE TABLE audit_archive.checkpoints (
    source_id varchar(64) PRIMARY KEY,
    source_snapshot_started_at timestamptz NOT NULL,
    source_snapshot text NOT NULL,
    completed_at timestamptz NOT NULL,
    scanned bigint NOT NULL CHECK (scanned >= 0),
    inserted bigint NOT NULL CHECK (inserted >= 0),
    expired bigint NOT NULL CHECK (expired >= 0),
    protocol integer NOT NULL CHECK (protocol = 1)
);
REVOKE ALL ON ALL TABLES IN SCHEMA audit_archive FROM PUBLIC;
GRANT USAGE ON SCHEMA audit_archive TO campus_audit_writer,campus_audit_retention;
GRANT SELECT,INSERT ON audit_archive.events TO campus_audit_writer;
GRANT SELECT,INSERT,UPDATE ON audit_archive.checkpoints TO campus_audit_writer;
GRANT SELECT(source_id,id,occurred_at),DELETE ON audit_archive.events TO campus_audit_retention;
COMMIT;
