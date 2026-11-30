#!/usr/bin/env python3
"""Socket-only owned disposable cluster. No external target or inherited DB env."""
import json
import os
from pathlib import Path
import pwd
import shutil
import signal
import subprocess
import sys
import tempfile
import uuid

if len(sys.argv) != 1:
    raise SystemExit("No arguments or external database targets accepted.")
def interrupted(_n, _f):
    raise SystemExit("Interrupted; cleaning up the owned test cluster.")
signal.signal(signal.SIGTERM, interrupted)
root = Path(__file__).resolve().parents[3]
api = root / "artifacts/api-server"
tools = {name: shutil.which(name) for name in ("initdb", "pg_ctl", "node")}
if not all(tools.values()):
    raise SystemExit("Local test tools required; no operational fallback.")
with tempfile.TemporaryDirectory(prefix="sedad-motor-repo-") as directory:
    home = Path(directory)
    home.chmod(0o700)
    socket = home / "socket"
    socket.mkdir(mode=0o700)
    data = home / "data"
    user = pwd.getpwuid(os.getuid()).pw_name
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": directory,
           "NODE_ENV": "test", "LANG": "C.UTF-8"}
    subprocess.run([tools["node"], str(api / "test/prepare-motor-postgres-tests.mjs"), directory],
                   cwd=api, env=env, check=True, timeout=90)
    subprocess.run([tools["initdb"], "-D", str(data), "-U", user,
                    "--auth-local=trust", "--auth-host=reject", "--encoding=UTF8", "--no-locale"],
                   cwd=directory, env=env, check=True, stdout=subprocess.DEVNULL, timeout=30)
    config = home / "target.json"
    config.write_text(json.dumps({"marker": "sedad-motor-private-v1", "root": directory,
                                 "host": str(socket), "port": 5432, "user": user,
                                 "database": "sedad_motor_disposable", "token": uuid.uuid4().hex}))
    config.chmod(0o600)
    started = False
    try:
        subprocess.run([tools["pg_ctl"], "-D", str(data), "-l", str(home / "postgres.log"),
                        "-o", f"-h '' -k {socket} -p 5432 -c unix_socket_permissions=0700",
                        "-w", "start"], cwd=directory, env=env, stdout=subprocess.DEVNULL, check=True, timeout=30)
        started = True
        subprocess.run([tools["node"], "--test", "--test-concurrency=1", str(home / "motor-tests.mjs")],
                       cwd=directory, env={**env, "SEDAD_MOTOR_TEST_TARGET": str(config)},
                       check=True, timeout=180)
    finally:
        # Even pg_ctl startup interrupted after spawning must stop its own server.
        if started or (data / "postmaster.pid").exists():
            subprocess.run([tools["pg_ctl"], "-D", str(data), "-m", "immediate", "-w", "stop"],
                           cwd=directory, env=env, stdout=subprocess.DEVNULL, check=True, timeout=30)
