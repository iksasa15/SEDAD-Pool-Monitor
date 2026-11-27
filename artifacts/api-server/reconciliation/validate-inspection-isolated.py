#!/usr/bin/env python3
"""Validate the inspector ONLY in an internally owned socket-only PG cluster.

No target arguments, operational URLs, inherited PG/DB credentials or migrations.
Requires installed PostgreSQL binaries; has no package/tool installation fallback.
"""
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True
from inspection_fixtures import SENTINEL, ident, literal, schema_fixture, history_fixture

PACKAGE = Path(__file__).resolve().parent
ROOT = PACKAGE.parents[2]
INSPECTOR = PACKAGE / "inspect-migration-history.psql.sql"
READER = "sedad_history_inspector"
COMPLETE = "Read-only inspection finished. No reconciliation, migration or storage activation was performed."
COUNT = 0


def check(value, message):
    if not value:
        raise AssertionError(message)


def sections(output):
    result, header = [], None
    for row in csv.reader(io.StringIO(output)):
        if len(row) > 1 and row[0] in {
            "database_name", "history_schema", "migration_relation", "expected_public_object",
            "other_schema", "table_name", "registered_source_tag",
        }:
            header = row
        elif header and len(row) == len(header):
            result.append(dict(zip(header, row)))
        else:
            header = None
    return result


class PrivateCluster:
    def __init__(self, home):
        self.home = Path(home).resolve()
        self.socket = self.home / "socket"
        self.data = self.home / "data"
        self.log = self.home / "server.log"
        self.user = pwd.getpwuid(os.getuid()).pw_name
        self.tools = {name: shutil.which(name) for name in ["initdb", "pg_ctl", "psql", "pg_dump"]}
        check(all(self.tools.values()), "PostgreSQL tools missing; no external fallback allowed.")
        self.env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": str(self.home), "LANG": "C.UTF-8"}
        self.socket.mkdir(mode=0o700)
        check(self.home.name.startswith("sedad-history-inspect-") and self.home.stat().st_mode & 0o077 == 0,
              "Owned private temporary root required.")
        self.started = False

    def command(self, argv, **kwargs):
        return subprocess.run(argv, env=self.env, check=True, capture_output=True, text=True, timeout=30, **kwargs)

    def start(self):
        self.command([self.tools["initdb"], "-D", str(self.data), "-U", self.user,
                      "--auth-local=trust", "--auth-host=reject", "--encoding=UTF8", "--no-locale"])
        options = (f"-h '' -k {self.socket} -p 5432 -c unix_socket_permissions=0700 "
                   "-c log_statement=all -c log_line_prefix='SEDAD app=%a user=%u db=%d '")
        self.command([self.tools["pg_ctl"], "-D", str(self.data), "-l", str(self.log), "-o", options, "-w", "start"])
        self.started = True
        self.sql("postgres", "CREATE ROLE sedad_history_inspector LOGIN NOSUPERUSER NOCREATEDB "
                 "NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;"
                 "ALTER ROLE sedad_history_inspector SET default_transaction_read_only=on;")

    def stop(self):
        if self.started:
            self.command([self.tools["pg_ctl"], "-D", str(self.data), "-m", "immediate", "-w", "stop"])
            self.started = False

    def connection(self, database, user=None):
        check(self.socket.resolve().parent == self.home and self.data.is_dir(), "Private socket target lost.")
        check(database == "postgres" or re.fullmatch(r"sedad_inspect_case_[0-9]+", database),
              "Unowned database target refused.")
        return ["-h", str(self.socket), "-p", "5432", "-U", user or self.user, "-d", database, "-w"]

    def sql(self, database, sql):
        return self.command([self.tools["psql"], "-X", *self.connection(database),
                             "-v", "ON_ERROR_STOP=1", "-At", "-c", sql]).stdout

    def create(self, number, state="current", records=None, ledger_kind="ordinary", omit=(), extra="",
               schema="drizzle", table="__drizzle_migrations"):
        db = f"sedad_inspect_case_{number}"
        self.sql("postgres", f"CREATE DATABASE {ident(db)};")
        self.sql(db, f"REVOKE ALL ON DATABASE {ident(db)} FROM PUBLIC;"
                    f"GRANT CONNECT ON DATABASE {ident(db)} TO {READER};"
                    "REVOKE ALL ON SCHEMA public FROM PUBLIC;"
                    f"GRANT USAGE ON SCHEMA public TO {READER};")
        identity = self.sql(db, "SELECT current_database(),inet_server_addr() IS NULL,current_setting('listen_addresses');").strip()
        check(identity == db + "|t|", "Fixture is not a socket-only internally owned database.")
        self.sql(db, schema_fixture(ROOT, state, omit))
        if records is not None:
            self.sql(db, history_fixture(records, schema, table, ledger_kind))
        if extra:
            self.sql(db, extra)
        return db

    def fingerprint(self, db):
        dump = self.command([self.tools["pg_dump"], *self.connection(db),
                             "--no-password", "--format=plain"]).stdout
        # Patched pg_dump versions generate a random client-side restrict token.
        # Nothing else (schemas, constraints, grants, sequences or rows) is omitted.
        dump = re.sub(r"^\\(?:un)?restrict [^\n]*\n", "", dump, flags=re.M)
        roles = self.sql(db, "SELECT rolname,rolsuper,rolcreatedb,rolcreaterole,rolreplication,"
                         "rolbypassrls,rolconfig FROM pg_roles WHERE rolname='sedad_history_inspector';")
        return hashlib.sha256((dump + roles).encode()).hexdigest()

    def inspect(self, db, tag, variables=None, success=True):
        env = {**self.env, "PGAPPNAME": tag}
        values = {"inspection_authorized": "true", "expected_database": db, "target_environment": "development",
                  "history_schema": "drizzle", "history_table": "__drizzle_migrations"}
        if variables:
            values.update(variables)
        argv = [self.tools["psql"], "-X", *self.connection(db, READER), "--csv", "-P", "footer=off",
                "-v", "VERBOSITY=verbose"]
        for key, value in values.items():
            if value is not None:
                argv += ["-v", key + "=" + value]
        argv += ["-f", str(INSPECTOR)]
        result = subprocess.run(argv, env=env, capture_output=True, text=True, timeout=20)
        if success:
            check(result.returncode == 0, f"{tag}: inspection failed: {result.stderr}")
            check(result.stdout.rstrip().endswith(COMPLETE), f"{tag}: completion marker missing.")
            check("\nROLLBACK\n" in result.stdout, f"{tag}: explicit ROLLBACK missing.")
            check("extra argument" not in result.stderr and not result.stderr, f"{tag}: unexpected stderr.")
        else:
            check(COMPLETE not in result.stdout, f"{tag}: refused/failed inspection claimed completion.")
        check(SENTINEL not in result.stdout, f"{tag}: application row leaked.")
        return result

    def statements(self, tag):
        text = self.log.read_text()
        chunks = re.split(r"(?=^SEDAD app=)", text, flags=re.M)
        return [re.split(r"LOG:\s+statement:\s*", chunk, maxsplit=1)[1].strip()
                for chunk in chunks if chunk.startswith(f"SEDAD app={tag} ") and re.search(r"LOG:\s+statement:", chunk)]

    def audit(self, db, tag, result, success=True):
        queries = self.statements(tag)
        for query in queries:
            # Recognize quotes BEFORE comments: a literal/identifier can contain --.
            code = re.sub(r"'(?:''|[^'])*'|\"(?:\"\"|[^\"])*\"|--[^\n]*", "''", query)
            check(re.match(r"^(BEGIN|SET|SELECT|WITH|ROLLBACK)\b", code, re.I), f"{tag}: non-read command.")
            check(not re.search(r"\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|TRUNCATE|COPY|CALL|DO|GRANT|REVOKE)\b",
                                code, re.I), f"{tag}: write found in executed SQL.")
        if success:
            check(queries and queries[-1].rstrip(";") == "ROLLBACK", f"{tag}: final backend command is not ROLLBACK.")
            for setting in ["statement_timeout = '10s'", "lock_timeout = '1s'",
                            "idle_in_transaction_session_timeout = '60s'"]:
                check(any(setting in q for q in queries), f"{tag}: timeout not set.")
            context = next(r for r in sections(result.stdout) if "database_name" in r)
            check(context["inspection_role"] == READER and context["transaction_read_only"] == "on",
                  f"{tag}: inspection did not use the read-only login/transaction.")
            check(context["transaction_isolation"] == "repeatable read" and context["statement_timeout"] == "10s"
                  and context["lock_timeout"] == "1s" and context["idle_transaction_timeout"] in {"60s", "1min"},
                  f"{tag}: actual transaction settings differ from the safety contract.")
            check(queries[0].rstrip(";") == "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
                  f"{tag}: read-only transaction was not explicit.")
        live = self.sql(db, f"SELECT count(*) FROM pg_stat_activity WHERE application_name={literal(tag)};").strip()
        check(live == "0", f"{tag}: inspection left a live backend/transaction.")


def validate_sources():
    metadata = json.loads((PACKAGE / "source-history.json").read_text())
    for item in [metadata["journal"], *metadata["sqlFiles"], *metadata["snapshots"]]:
        raw = (ROOT / item["path"]).read_bytes()
        check(hashlib.sha256(raw).hexdigest() == item["sha256"], "Source fingerprint drift: " + item["path"])
    script = INSPECTOR.read_text()
    for item in metadata["sqlFiles"]:
        check(item["sha256"] in script, "Embedded source hash drift.")
    return metadata


def run():
    global COUNT
    check(len(sys.argv) == 1, "No target, host, URL or other arguments are accepted.")
    metadata = validate_sources()
    registered = [r for r in metadata["sqlFiles"] if r["registered"]]
    canonical = [(r["sha256"], int(r["journalWhenMs"])) for r in registered]
    patches = [(r["sha256"], 1000 + i) for i, r in enumerate(metadata["sqlFiles"]) if not r["registered"]]

    def scenario(cluster, name, *, state="current", records=None, kind="ordinary", omit=(), extra="",
                 schema="drizzle", table="__drizzle_migrations", variables=None, assertions=()):
        global COUNT
        COUNT += 1
        db = cluster.create(COUNT, state, records, kind, omit, extra, schema, table)
        before = cluster.fingerprint(db)
        outputs = []
        for repeat in range(2):
            tag = f"inspect_{COUNT}_{repeat}"
            result = cluster.inspect(db, tag, variables)
            cluster.audit(db, tag, result)
            check(cluster.fingerprint(db) == before, name + ": persisted database state changed.")
            for assertion in assertions:
                assertion(sections(result.stdout), result.stdout)
            outputs.append(result.stdout)
        check(outputs[0] == outputs[1], name + ": report is not repeatable.")
        print("PASS:", name, "(two identical reports; database unchanged)")
        return db

    def has(field, value, count=None):
        def assertion(rows, _output):
            matches = [r for r in rows if r.get(field) == value]
            check(len(matches) == count if count is not None else bool(matches),
                  f"Expected {field}={value}, count={count}; got {len(matches)}.")
        return assertion

    def coverage(tag, count):
        def assertion(rows, _output):
            row = next(r for r in rows if r.get("registered_source_tag") == tag)
            check(row["exact_pair_record_count"] == str(count), "Wrong registered-source coverage: " + tag)
        return assertion

    def object_exists(name, value):
        def assertion(rows, _output):
            row = next(r for r in rows if r.get("expected_public_object") == name)
            check(row["exists_in_public"] == value, "Unexpected object presence: " + name)
        return assertion

    with tempfile.TemporaryDirectory(prefix="sedad-history-inspect-") as home:
        cluster = PrivateCluster(home)
        signal.signal(signal.SIGTERM, lambda *_: sys.exit("Interrupted; cleaning owned disposable cluster."))
        try:
            cluster.start()
            scenario(cluster, "No ledger and no source objects", state="none",
                     assertions=[object_exists("pool_devices", "f")])
            scenario(cluster, "Objects exist without a ledger", state="baseline",
                     assertions=[object_exists("pool_devices", "t"), has("source_comparison", "EXACT_REGISTERED_SOURCE_PAIR", 0)])
            scenario(cluster, "Eligible but empty synthetic ledger", records=[],
                     assertions=[has("applied_record_count", "0")])
            healthy = scenario(cluster, "Both registered source pairs and complete current object shapes", records=canonical,
                               assertions=[has("source_comparison", "EXACT_REGISTERED_SOURCE_PAIR", 2),
                                           has("applied_record_count", "2"), object_exists("esp32_telemetry", "t"),
                                           coverage("0000_records_baseline", 1), coverage("0001_yummy_doctor_strange", 1)])
            scenario(cluster, "Standalone overlapping table shapes without a ledger", state="patches",
                     assertions=[object_exists("pi_device_associations", "t"), object_exists("scoped_access_grants", "t"),
                                 object_exists("esp32_telemetry", "f"), has("conname", "scoped_access_grants_user_id_fkey")])
            scenario(cluster, "Standalone hashes recorded in a synthetic ledger", state="patches", records=patches,
                     assertions=[has("source_comparison", "STANDALONE_SOURCE_HASH_NOT_REGISTERED", 2)])
            scenario(cluster, "Duplicate migration records", records=[canonical[0], *canonical],
                     assertions=[has("same_hash_record_count", "2", 2), has("same_watermark_record_count", "2", 2),
                                 coverage("0000_records_baseline", 2)])
            scenario(cluster, "Unexpected hash at a known watermark", records=[canonical[0], ("0"*64, canonical[1][1])],
                     assertions=[has("source_comparison", "KNOWN_WATERMARK_WITH_DIFFERENT_HASH", 1)])
            scenario(cluster, "Unknown future history", records=[("1"*64, canonical[1][1]+1000)],
                     assertions=[has("source_comparison", "UNKNOWN_SOURCE_HISTORY", 1), has("watermark_newer_than_source", "t")])
            scenario(cluster, "BIGINT maximum watermark is reported without precision loss", records=[("2"*64, 9223372036854775807)],
                     assertions=[has("journal_watermark_ms", "9223372036854775807"), has("watermark_newer_than_source", "t")])
            scenario(cluster, "NULL watermark cannot establish a registered pair", records=[(canonical[0][0], None)],
                     assertions=[has("source_comparison", "SOURCE_HASH_WITH_DIFFERENT_WATERMARK", 1),
                                 coverage("0000_records_baseline", 0)])
            scenario(cluster, "Known hash with a different watermark", records=[(canonical[0][0], canonical[0][1]+1)],
                     assertions=[has("source_comparison", "SOURCE_HASH_WITH_DIFFERENT_WATERMARK", 1)])
            scenario(cluster, "Partial history despite complete current schema", records=canonical[:1],
                     assertions=[has("applied_record_count", "1"), object_exists("esp32_telemetry", "t"),
                                 coverage("0001_yummy_doctor_strange", 0)])
            scenario(cluster, "Generated ledger pair but only baseline objects", records=canonical[1:], state="baseline",
                     assertions=[has("source_comparison", "EXACT_REGISTERED_SOURCE_PAIR", 1), object_exists("esp32_telemetry", "f"),
                                 coverage("0000_records_baseline", 0)])
            scenario(cluster, "Matching records with a missing telemetry table", records=canonical, omit=("public.esp32_telemetry",),
                     assertions=[has("source_comparison", "EXACT_REGISTERED_SOURCE_PAIR", 2), object_exists("esp32_telemetry", "f")])
            scenario(cluster, "Renamed expected object is absent under its original name", records=canonical,
                     extra="ALTER TABLE public.pi_device_associations RENAME TO archived_pi_associations;",
                     assertions=[object_exists("pi_device_associations", "f")])
            scenario(cluster, "Moved object and actual non-public FK targets", records=canonical,
                     extra="CREATE SCHEMA archived; ALTER TABLE public.pool_devices SET SCHEMA archived;",
                     assertions=[object_exists("pool_devices", "f"), has("other_schema", "archived")])
            scenario(cluster, "History discovery does not read unselected rows", records=canonical,
                     variables={"history_schema": None, "history_table": None},
                     assertions=[has("inspection_coverage", "DISCOVERY_ONLY_NOT_SELECTED"), has("source_comparison", "EXACT_REGISTERED_SOURCE_PAIR", 0)])
            scenario(cluster, "Custom ledger is not inferred absent when unselected", records=canonical,
                     schema="synthetic_custom", table="migration_log",
                     variables={"history_schema": None, "history_table": None},
                     assertions=[has("source_comparison", "EXACT_REGISTERED_SOURCE_PAIR", 0)])
            scenario(cluster, "No SELECT permission is not an empty ledger", records=canonical,
                     extra=f"REVOKE SELECT ON drizzle.__drizzle_migrations FROM {READER};",
                     assertions=[has("inspection_coverage", "INSUFFICIENT_PRIVILEGE"), has("applied_record_count", "0", 0)])
            scenario(cluster, "No schema USAGE is not an empty ledger", records=canonical,
                     extra=f"REVOKE USAGE ON SCHEMA drizzle FROM {READER};",
                     assertions=[has("inspection_coverage", "INSUFFICIENT_PRIVILEGE"), has("applied_record_count", "0", 0)])
            scenario(cluster, "RLS ledger is skipped", records=canonical, kind="rls",
                     assertions=[has("inspection_coverage", "RLS_REQUIRES_MANUAL_REVIEW"), has("applied_record_count", "0", 0)])
            scenario(cluster, "Unexpected history columns are skipped", records=[], kind="wrong-shape",
                     assertions=[has("inspection_coverage", "UNEXPECTED_COLUMN_SHAPE")])
            scenario(cluster, "Views are not read as history", records=[], kind="view",
                     assertions=[has("inspection_coverage", "NOT_A_PLAIN_LOCAL_TABLE")])
            scenario(cluster, "Partitioned history is not read", records=[], kind="partitioned",
                     assertions=[has("inspection_coverage", "NOT_A_PLAIN_LOCAL_TABLE")])
            scenario(cluster, "Quoted custom ledger identifiers cannot inject SQL", records=canonical,
                     schema="odd'\"schema", table='ledger"; DROP TABLE public.users;--',
                     variables={"history_schema": "odd'\"schema", "history_table": 'ledger"; DROP TABLE public.users;--'},
                     assertions=[has("source_comparison", "EXACT_REGISTERED_SOURCE_PAIR", 2), object_exists("users", "t")])
            for label, variables in [
                ("Missing authorization acknowledgment", {"inspection_authorized": None}),
                ("Denied authorization acknowledgment", {"inspection_authorized": "false"}),
                ("Missing explicit database", {"expected_database": None}),
                ("Missing environment label", {"target_environment": None}),
                ("Wrong database", {"expected_database": "not_the_fixture"}),
                ("Invalid environment label", {"target_environment": "invented"}),
                ("Incomplete history selection", {"history_schema": "", "history_table": "__drizzle_migrations"}),
                ("History schema without table selection", {"history_schema": "drizzle", "history_table": ""}),
            ]:
                COUNT += 1
                before = cluster.fingerprint(healthy)
                tag = f"inspect_{COUNT}_refused"
                result = cluster.inspect(healthy, tag, variables, success=False)
                check("STOP:" in result.stdout and not result.stderr, label + ": explicit clean refusal missing.")
                cluster.audit(healthy, tag, result, success=False)
                check(before == cluster.fingerprint(healthy), label + ": state changed.")
                print("PASS:", label, "(refused; no completed inspection)")
            # Lock timeout: setup owns the lock; the inspector owns no write rights.
            # Snapshot before acquiring it, compare again after releasing it.
            COUNT += 1
            before = cluster.fingerprint(healthy)
            blocker_env = {**cluster.env, "PGAPPNAME": "synthetic_lock_holder"}
            blocker = subprocess.Popen(
                [cluster.tools["psql"], "-X", *cluster.connection(healthy), "-v", "ON_ERROR_STOP=1",
                 "-c", "BEGIN; LOCK TABLE drizzle.__drizzle_migrations IN ACCESS EXCLUSIVE MODE;"
                 "SELECT pg_sleep(8); ROLLBACK;"],
                env=blocker_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                deadline = time.monotonic() + 3
                while True:
                    locked = cluster.sql(healthy, "SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a USING(pid)"
                                         " WHERE a.application_name='synthetic_lock_holder' AND l.granted"
                                         " AND l.mode='AccessExclusiveLock';").strip()
                    if locked != "0":
                        break
                    check(time.monotonic() < deadline, "Synthetic lock was not acquired.")
                    time.sleep(.02)
                for repeat in range(2):
                    tag = f"inspect_{COUNT}_timeout_{repeat}"
                    start = time.monotonic()
                    result = cluster.inspect(healthy, tag, success=False)
                    check(result.returncode != 0 and "55P03" in result.stderr, "Expected real lock_timeout SQLSTATE.")
                    check(.7 < time.monotonic() - start < 5, "Lock failure did not respect bounded timeout.")
                    cluster.audit(healthy, tag, result, success=False)
            finally:
                # Only a backend in our validated fixture database with this exact app name.
                cluster.sql(healthy, "SELECT pg_cancel_backend(pid) FROM pg_stat_activity"
                            " WHERE application_name='synthetic_lock_holder' AND datname=current_database();")
                blocker.wait(timeout=12)
            check(cluster.fingerprint(healthy) == before, "Timeout inspections changed persistent state.")
            print("PASS: Enforced one-second lock timeout twice (55P03; disconnected transactions rolled back)")
            COUNT += 1
            refused = subprocess.run(
                [sys.executable, "-B", str(Path(__file__).resolve()), "--host=external.invalid"],
                env=cluster.env, capture_output=True, text=True, timeout=10)
            check(refused.returncode != 0 and "No target, host, URL or other arguments are accepted" in refused.stderr,
                  "External target argument was not refused before starting a cluster.")
            print("PASS: External database target arguments refused before any connection")
            COUNT += 1
            denied = subprocess.run(
                [cluster.tools["psql"], "-X", *cluster.connection(healthy, READER), "-v", "VERBOSITY=verbose",
                 "-c", "SELECT value FROM fixture_audit.sentinel;"],
                env=cluster.env, capture_output=True, text=True, timeout=10)
            check(denied.returncode != 0 and "42501" in denied.stderr and SENTINEL not in denied.stdout,
                  "Inspector login unexpectedly has application-data access.")
            check(cluster.fingerprint(healthy) == before, "Privilege probe changed persistent state.")
            print("PASS: Inspector login cannot read synthetic application rows (42501)")
            print(f"PASS: {COUNT} synthetic scenarios; no operational connections, migrations or withheld tests.")
        finally:
            cluster.stop()


if __name__ == "__main__":
    run()
