"""Run actual HTTP/repository tests in a throwaway PostgreSQL cluster.

Requires Node/pnpm plus PostgreSQL initdb, pg_ctl and psql on PATH.
Never inherits source database, Clerk or device credentials.
"""
import getpass
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
from urllib.parse import quote

root = Path(__file__).resolve().parents[3]
api = root / "artifacts/api-server"
env = {"PATH": os.environ["PATH"], "HOME": os.environ.get("HOME", "/tmp")}
for tool in ["initdb", "pg_ctl", "psql", "node"]:
    if not shutil.which(tool):
        raise SystemExit(f"Required test tool missing: {tool}")
output = root / "generated-artifacts/device-scoping"
output.mkdir(parents=True, exist_ok=True)
bundle = output / "sensor-device-scoping.test.mjs"
subprocess.run(["node", "--input-type=module", "-e",
    "import {build} from 'esbuild'; await build({"
    f"entryPoints:[{json.dumps(str(api / 'test/sensor-device-scoping.test.mjs'))}],"
    f"outfile:{json.dumps(str(bundle))},"
    "bundle:true,platform:'node',format:'esm',external:['pg-native'],"
    "banner:{js:\"import {createRequire} from 'node:module'; globalThis.require=createRequire(import.meta.url);\"}"
    "});"], cwd=api, env=env, check=True)

with tempfile.TemporaryDirectory(prefix="sedad-scope-", dir="/tmp") as directory:
    data = Path(directory) / "data"
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    user = getpass.getuser()
    subprocess.run(["initdb", "-D", str(data), "--auth=trust", "--no-locale"],
                   env=env, stdout=subprocess.DEVNULL, check=True)
    started = False
    try:
        subprocess.run(["pg_ctl", "-D", str(data), "-l", str(Path(directory) / "postgres.log"),
                        "-o", f"-h '' -k {directory} -p {port}", "-w", "start"],
                       env=env, stdout=subprocess.DEVNULL, check=True)
        started = True
        psql = ["psql", "-X", "-h", directory, "-p", str(port), "-U", user, "-v", "ON_ERROR_STOP=1"]
        subprocess.run(psql + ["-d", "postgres", "-c", "CREATE DATABASE sedad_sensor_scoping_test"],
                       env=env, stdout=subprocess.DEVNULL, check=True)
        # Legacy baseline is sufficient for the sensor fixtures; the new
        # association migration is then tested against that existing schema.
        for name in ["0000_records_baseline.sql", "0001_pi_device_associations.sql", "0002_scoped_access_grants.sql"]:
            subprocess.run(psql + ["-d", "sedad_sensor_scoping_test", "-f", str(root / "lib/db/drizzle" / name)],
                           env=env, stdout=subprocess.DEVNULL, check=True)
        test_env = {
            **env, "NODE_ENV": "test", "LOG_LEVEL": "silent",
            "SEDAD_SCOPING_ISOLATED": "yes",
            "DATABASE_URL": f"postgresql://{quote(user)}@localhost:{port}/sedad_sensor_scoping_test?host={quote(directory)}",
        }
        subprocess.run(["node", "--test", str(bundle)], cwd=root, env=test_env, check=True, timeout=90)
    finally:
        if started:
            subprocess.run(["pg_ctl", "-D", str(data), "-m", "immediate", "-w", "stop"],
                           env=env, stdout=subprocess.DEVNULL, check=True)
