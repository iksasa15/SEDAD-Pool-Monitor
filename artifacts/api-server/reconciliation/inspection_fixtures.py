"""Synthetic end states, NOT a migration reader/executor or a repair tool."""
import copy
import json

SENTINEL = "SYNTHETIC_APPLICATION_ROW_MUST_NOT_APPEAR"
HISTORY_SCHEMA = "drizzle"
HISTORY_TABLE = "__drizzle_migrations"


def ident(value):
    return '"' + value.replace('"', '""') + '"'


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def schema_fixture(root, state="current", omit=()):
    """Emit one complete synthetic end state from immutable snapshot metadata.

    Never opens a migration SQL file or runs journal operations. No user rows
    are copied. This emitter supports only the reviewed snapshot features.
    """
    folder = root / "lib/db/drizzle/meta"
    baseline = json.loads((folder / "0000_snapshot.json").read_text())
    current = json.loads((folder / "0001_snapshot.json").read_text())
    if state == "none":
        tables = {}
    elif state == "baseline":
        tables = copy.deepcopy(baseline["tables"])
    elif state == "patches":
        tables = copy.deepcopy(baseline["tables"])
        for name in ["public.pi_device_associations", "public.scoped_access_grants"]:
            tables[name] = copy.deepcopy(current["tables"][name])
        scoped = tables["public.scoped_access_grants"]
        # Reproduce standalone default-derived names, without replaying its SQL.
        for group in ["compositePrimaryKeys", "foreignKeys", "checkConstraints"]:
            for item in scoped[group].values():
                item["name"] = {
                    "scoped_access_grants_environment_issuer_clerk_subject_pk": "scoped_access_grants_pkey",
                    "scoped_access_grants_user_id_users_id_fk": "scoped_access_grants_user_id_fkey",
                    "scoped_access_grants_pool_check": "scoped_access_grants_pool_scope_check",
                }.get(item["name"], item["name"])
    else:
        assert state == "current"
        tables = copy.deepcopy(current["tables"])
    tables = {name: table for name, table in tables.items() if name not in omit}
    sql, foreign = [], []
    columns = lambda names: ",".join(ident(n) for n in names)
    for table in tables.values():
        assert not table.get("schema") and not table.get("policies") and not table.get("isRLSEnabled")
        fields = []
        for column in table["columns"].values():
            assert column["type"] in {"text", "boolean", "integer", "double precision", "timestamp with time zone"}
            assert not column.get("generated") and not column.get("identity")
            field = ident(column["name"]) + " " + column["type"]
            if column["primaryKey"]:
                field += " PRIMARY KEY"
            if column["notNull"]:
                field += " NOT NULL"
            if "default" in column:
                default = column["default"]
                field += " DEFAULT " + (str(default).lower() if isinstance(default, bool) else str(default))
            fields.append(field)
        for item in table["compositePrimaryKeys"].values():
            fields.append(f'CONSTRAINT {ident(item["name"])} PRIMARY KEY ({columns(item["columns"])})')
        for item in table["uniqueConstraints"].values():
            assert not item.get("nullsNotDistinct")
            fields.append(f'CONSTRAINT {ident(item["name"])} UNIQUE ({columns(item["columns"])})')
        for item in table["checkConstraints"].values():
            fields.append(f'CONSTRAINT {ident(item["name"])} CHECK ({item["value"]})')
        target = "public." + ident(table["name"])
        sql.append(f'CREATE TABLE {target} ({",".join(fields)});')
        for item in table["foreignKeys"].values():
            assert item["onDelete"] in {"no action", "cascade"} and item["onUpdate"] == "no action"
            foreign.append(f'ALTER TABLE {target} ADD CONSTRAINT {ident(item["name"])} '
                           f'FOREIGN KEY ({columns(item["columnsFrom"])}) REFERENCES public.{ident(item["tableTo"])}'
                           f'({columns(item["columnsTo"])}) ON DELETE {item["onDelete"]} ON UPDATE NO ACTION;')
        for item in table["indexes"].values():
            assert not item.get("concurrently") and not item.get("with") and item["method"] == "btree"
            assert all(not c["isExpression"] for c in item["columns"])
            indexed = ",".join(ident(c["expression"]) + (" ASC" if c["asc"] else " DESC")
                               + " NULLS " + c["nulls"].upper() for c in item["columns"])
            sql.append(f'CREATE {"UNIQUE " if item["isUnique"] else ""}INDEX {ident(item["name"])} ON {target} ({indexed});')
    sql += foreign
    # A row that must not be read or returned by the inspector.
    sql += [
        "CREATE SCHEMA fixture_audit;",
        "CREATE TABLE fixture_audit.sentinel(id integer PRIMARY KEY,value text NOT NULL);",
        f"INSERT INTO fixture_audit.sentinel VALUES(1,{literal(SENTINEL)});",
    ]
    return "\n".join(sql)


def history_fixture(records, schema=HISTORY_SCHEMA, table=HISTORY_TABLE, kind="ordinary"):
    """Initial synthetic ledger seed only; no observed/live ledger is altered."""
    target = ident(schema) + "." + ident(table)
    sql = [f"CREATE SCHEMA {ident(schema)};"]
    shape = "id integer,hash text NOT NULL,created_at bigint"
    if kind == "wrong-shape":
        sql.append(f"CREATE TABLE {target}(id integer,hash text,created_at text);")
    elif kind == "view":
        sql += [f"CREATE TABLE {ident(schema)}.fixture_rows({shape});",
                f"CREATE VIEW {target} AS SELECT * FROM {ident(schema)}.fixture_rows;"]
    elif kind == "partitioned":
        sql += [f"CREATE TABLE {target}({shape}) PARTITION BY RANGE(created_at);",
                f"CREATE TABLE {ident(schema)}.fixture_partition PARTITION OF {target} DEFAULT;"]
    else:
        sql.append(f"CREATE TABLE {target}({shape});")
    if records:
        assert kind not in {"view", "wrong-shape"}
        values = ",".join(f"({i},{literal(sha)},{'NULL' if when is None else int(when)})"
                          for i, (sha, when) in enumerate(records, 1))
        sql.append(f"INSERT INTO {target}(id,hash,created_at) VALUES{values};")
    if kind == "rls":
        sql.append(f"ALTER TABLE {target} ENABLE ROW LEVEL SECURITY;")
    sql += [f"GRANT USAGE ON SCHEMA {ident(schema)} TO sedad_history_inspector;",
            f"GRANT SELECT ON {target} TO sedad_history_inspector;"]
    return "\n".join(sql)
