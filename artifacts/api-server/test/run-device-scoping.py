"""Real HTTP/repository regressions in an owned fixture-only PostgreSQL cluster.

No target arguments, migration execution, inherited credentials or external fallback.
"""
import json
import os
from pathlib import Path
import pwd
import shutil
import signal
import subprocess
import sys
import tempfile

if len(sys.argv) != 1:
    raise SystemExit("No external database target or arguments are accepted.")
signal.signal(signal.SIGTERM, lambda *_: sys.exit("Stopping owned device-scoping cluster."))
root = Path(__file__).resolve().parents[3]
api = root / "artifacts/api-server"
tools = {name: shutil.which(name) for name in ["initdb", "pg_ctl", "psql", "node"]}
if not all(tools.values()):
    raise SystemExit("Local test tools missing; no external fallback is permitted.")

with tempfile.TemporaryDirectory(prefix="sedad-scope-", dir="/tmp") as directory:
    home = Path(directory)
    home.chmod(0o700)
    socket = home / "socket"
    socket.mkdir(mode=0o700)
    data = home / "data"
    user = pwd.getpwuid(os.getuid()).pw_name
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": directory,
           "NODE_ENV": "test", "LOG_LEVEL": "silent", "LANG": "C.UTF-8"}
    run = lambda argv, **kw: subprocess.run(argv, env=env, cwd=directory,
                                           check=True, timeout=90, **kw)
    run([tools["node"], str(api / "test/prepare-device-scoping-tests.mjs"), directory])
    run([tools["initdb"], "-D", str(data), "-U", user, "--auth-local=trust",
         "--auth-host=reject", "--encoding=UTF8", "--no-locale"], stdout=subprocess.DEVNULL)
    config = home / "test-target.json"
    config.write_text(json.dumps({
        "marker": "sedad-private-device-scoping-v1", "root": directory,
        "host": str(socket), "port": 5432, "user": user,
        "database": "sedad_sensor_scoping_test",
    }), encoding="utf8")
    config.chmod(0o600)
    started = False
    try:
        run([tools["pg_ctl"], "-D", str(data), "-l", str(home / "postgres.log"), "-o",
             f"-h '' -k {socket} -p 5432 -c unix_socket_permissions=0700", "-w", "start"],
            stdout=subprocess.DEVNULL)
        started = True
        run([tools["psql"], "-X", "-h", str(socket), "-p", "5432", "-U", user, "-w",
             "-v", "ON_ERROR_STOP=1", "-d", "postgres", "-c",
             "CREATE DATABASE sedad_sensor_scoping_test"], stdout=subprocess.DEVNULL)
        child = {**env, "SEDAD_SCOPING_TEST_CONFIG": str(config)}
        for name in ["device-scoping-isolation.test.mjs", "sensor-device-scoping.test.mjs"]:
            subprocess.run([tools["node"], "--test", "--test-concurrency=1", str(home / name)],
                           env=child, cwd=directory, check=True, timeout=120)
    finally:
        if started or (data / "postmaster.pid").exists():
            run([tools["pg_ctl"], "-D", str(data), "-m", "immediate", "-w", "stop"],
                stdout=subprocess.DEVNULL)
