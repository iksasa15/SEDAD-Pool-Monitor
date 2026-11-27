#!/usr/bin/env python3
"""Own socket-only disposable cluster. Never reads an operational connection URL.

No arbitrary target/config arguments; no inherited child credentials or PG env.
All created files and databases belong to this run and are removed on exit.
"""
import json
import os
from pathlib import Path
import pwd
import signal
import shutil
import subprocess
import sys
import tempfile

if len(sys.argv) != 1:
    raise SystemExit("No external target or arguments are accepted.")
def terminate(_number, _frame):
    raise SystemExit("Isolated runner terminated; stopping its owned cluster.")
signal.signal(signal.SIGTERM, terminate)
root = Path(__file__).resolve().parents[3]
api = root / "artifacts/api-server"
# Optional outbound synthetic transcript, never a connection/target override.
transcript = os.environ.get("SEDAD_SYNTHETIC_CONTRACT_FILE")
if transcript:
    file = Path(transcript)
    parent = file.parent
    if (not str(parent).startswith("/tmp/sedad-synthetic-flow-") or
        parent.parent != Path("/tmp") or file.name != "contract.json" or
        parent.resolve() != parent or parent.stat().st_mode & 0o077 or
        parent.stat().st_uid != os.getuid() or file.exists()):
        raise SystemExit("Only a fresh private synthetic transcript path is allowed.")
tools = {name: shutil.which(name) for name in ("initdb", "pg_ctl", "node")}
if not all(tools.values()):
    raise SystemExit("Missing local PostgreSQL or Node test tool; no fallback is permitted.")
with tempfile.TemporaryDirectory(prefix="sedad-alarm-repo-") as directory:
    home = Path(directory)
    home.chmod(0o700)
    socket = home / "socket"
    socket.mkdir(mode=0o700)
    data = home / "data"
    user = pwd.getpwuid(os.getuid()).pw_name
    # Allowlist, not a filtered copy of the parent environment. Includes no PG,
    # DB, Clerk/device credentials, service files, dotenv or Node preload hooks.
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": directory,
           "NODE_ENV": "test", "LANG": "C.UTF-8"}
    subprocess.run([tools["node"], str(api / "test/prepare-alarm-postgres-tests.mjs"), directory],
                   env=env, cwd=api, check=True, timeout=90)
    subprocess.run([tools["initdb"], "-D", str(data), "-U", user,
                    "--auth-local=trust", "--auth-host=reject", "--encoding=UTF8", "--no-locale"],
                   env=env, cwd=directory, stdout=subprocess.DEVNULL, check=True, timeout=30)
    started = False
    config = home / "test-target.json"
    config.write_text(json.dumps({
        "marker": "sedad-private-disposable-alarm-repository-v1",
        "root": directory, "host": str(socket), "port": 5432,
        "user": user, "database": "postgres",
    }), encoding="utf8")
    config.chmod(0o600)
    try:
        subprocess.run([tools["pg_ctl"], "-D", str(data), "-l", str(home / "postgres.log"),
                        "-o", f"-h '' -k {socket} -p 5432 -c unix_socket_permissions=0700",
                        "-w", "start"], env=env, cwd=directory,
                       stdout=subprocess.DEVNULL, check=True, timeout=30)
        started = True
        child = {**env, "SEDAD_ALARM_TEST_CONFIG": str(config),
                 "SEDAD_ALARM_SOURCE_ROOT": str(root)}
        if transcript:
            child["SEDAD_SYNTHETIC_CONTRACT_FILE"] = transcript
        subprocess.run([tools["node"], "--test", "--test-concurrency=1",
                        str(home / "alarm-postgres-integration.test.mjs")],
                       env=child, cwd=directory, check=True, timeout=150)
    except subprocess.CalledProcessError:
        # Server logs can contain synthetic test SQL. Do not dump arbitrary
        # environment/process diagnostics or inherit a different database target.
        raise SystemExit("Isolated alarm repository verification failed; see focused test output.")
    finally:
        if started:
            subprocess.run([tools["pg_ctl"], "-D", str(data), "-m", "immediate", "-w", "stop"],
                           env=env, cwd=directory, stdout=subprocess.DEVNULL,
                           check=True, timeout=30)
