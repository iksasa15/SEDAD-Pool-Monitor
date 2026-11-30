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


class CleanupFailure(RuntimeError):
    """Owned files must be preserved when server shutdown is uncertain."""


def cleanup_directory(home, pg_ctl, env, attempted, started):
    """Never infer server exit merely from a stop command succeeding."""
    if attempted:
        try:
            subprocess.run([pg_ctl, "-D", str(home / "data"), "-m", "immediate", "-w", "stop"],
                           cwd=home, env=env, stdout=subprocess.DEVNULL,
                           stderr=subprocess.DEVNULL, check=True, timeout=30)
        except (OSError, subprocess.SubprocessError):
            pass  # A separate status check, not this result, decides deletion.
        try:
            status = subprocess.run([pg_ctl, "-D", str(home / "data"), "status"],
                                    cwd=home, env=env, stdout=subprocess.DEVNULL,
                                    stderr=subprocess.DEVNULL, check=False, timeout=10)
            stopped = status.returncode == 3  # pg_ctl: server is not running.
        except (OSError, subprocess.SubprocessError):
            stopped = False
        # An interrupted/unconfirmed startup may still be spawning a postmaster
        # before it writes postmaster.pid. Preserve even if status currently says
        # "not running"; do not race a late startup child.
        if not stopped or not started:
            raise CleanupFailure(f"Shutdown/startup uncertain; private test directory preserved: {home}")
    shutil.rmtree(home)


def main():
    if sys.argv[1:] not in ([], ["--focus-incarnation"]):
        raise SystemExit("Only the fixed --focus-incarnation test selector is accepted; no external targets.")
    selection = ["--test-name-pattern=incarnation"] if sys.argv[1:] else []

    def interrupted(_n, _f):
        raise SystemExit("Interrupted; checking the owned test cluster before cleanup.")

    signal.signal(signal.SIGTERM, interrupted)
    root = Path(__file__).resolve().parents[3]
    api = root / "artifacts/api-server"
    tools = {name: shutil.which(name) for name in ("initdb", "pg_ctl", "node")}
    if not all(tools.values()):
        raise SystemExit("Local test tools required; no operational fallback.")
    # Explicit lifetime: TemporaryDirectory would delete even after stop failure.
    home = Path(tempfile.mkdtemp(prefix="sedad-motor-repo-"))
    home.chmod(0o700)
    attempted = started = False
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": str(home),
           "NODE_ENV": "test", "LANG": "C.UTF-8"}
    try:
        socket = home / "socket"
        socket.mkdir(mode=0o700)
        data = home / "data"
        user = pwd.getpwuid(os.getuid()).pw_name
        subprocess.run([sys.executable, "-B", str(api / "test/motor-postgres-runner-cleanup.test.py")],
                       cwd=home, env=env, check=True, timeout=30)
        subprocess.run([tools["node"], str(api / "test/prepare-motor-postgres-tests.mjs"), str(home)],
                       cwd=api, env=env, check=True, timeout=90)
        subprocess.run([tools["initdb"], "-D", str(data), "-U", user,
                        "--auth-local=trust", "--auth-host=reject", "--encoding=UTF8", "--no-locale"],
                       cwd=home, env=env, check=True, stdout=subprocess.DEVNULL, timeout=30)
        config = home / "target.json"
        config.write_text(json.dumps({"marker": "sedad-motor-private-v1", "root": str(home),
                                     "host": str(socket), "port": 5432, "user": user,
                                     "database": "sedad_motor_disposable", "token": uuid.uuid4().hex}))
        config.chmod(0o600)
        attempted = True
        subprocess.run([tools["pg_ctl"], "-D", str(data), "-l", str(home / "postgres.log"),
                        "-o", f"-h '' -k {socket} -p 5432 -c unix_socket_permissions=0700",
                        "-w", "start"], cwd=home, env=env, stdout=subprocess.DEVNULL, check=True, timeout=30)
        started = True
        subprocess.run([tools["node"], "--test", "--test-concurrency=1", *selection, str(home / "motor-tests.mjs")],
                       cwd=home, env={**env, "SEDAD_MOTOR_TEST_TARGET": str(config)},
                       check=True, timeout=180)
    finally:
        # Ignore further catchable termination while verifying cleanup. SIGKILL
        # cannot be intercepted and must never be claimed as handled.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        cleanup_directory(home, tools["pg_ctl"], env, attempted, started)


if __name__ == "__main__":
    main()
