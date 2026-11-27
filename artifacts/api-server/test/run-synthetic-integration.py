#!/usr/bin/env python3
"""Private backend→HTTP DTO→mocked native flow, then permitted regressions.

Accepts no target or service URL. Never launches release/browser/live DB suites.
"""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile

if len(sys.argv) != 1:
    raise SystemExit("No target or arguments accepted.")
signal.signal(signal.SIGTERM, lambda *_: sys.exit("Stopping synthetic integration and owned children."))
root = Path(__file__).resolve().parents[3]
api = root / "artifacts/api-server"
mobile = root / "artifacts/mobile"
node = shutil.which("node")
if not node:
    raise SystemExit("Installed Node required; no install/fallback.")

with tempfile.TemporaryDirectory(prefix="sedad-synthetic-flow-", dir="/tmp") as directory:
    home = Path(directory)
    home.chmod(0o700)
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": directory, "LANG": "C.UTF-8",
           "NODE_ENV": "test", "LOG_LEVEL": "silent", "CI": "1"}
    def run(label, argv, cwd=root, extra=None):
        print(f"\n=== {label} ===", flush=True)
        child = subprocess.Popen(argv, env={**env, **(extra or {})}, cwd=cwd)
        try:
            result = child.wait(timeout=240)
            if result:
                raise subprocess.CalledProcessError(result, argv)
        except BaseException:
            if child.poll() is None:
                # Give private DB runners their SIGTERM/finally cleanup window.
                child.terminate()
                try:
                    child.wait(timeout=40)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            raise
    handoff = {"SEDAD_SYNTHETIC_CONTRACT_FILE": str(home / "contract.json")}
    run("Private PostgreSQL regressions plus synthetic observation flow",
        [sys.executable, "-B", str(api / "test/run-alarm-postgres-isolated.py")], extra=handoff)
    if not (home / "contract.json").is_file():
        raise SystemExit("Backend did not capture a fresh HTTP contract; no fallback permitted.")
    # Use the installed pnpm shim: it supplies its own dependency-resolution
    # paths (including Babel runtime), without inheriting caller NODE_PATH.
    jest = [str(mobile / "node_modules/.bin/jest"), "--config", "jest.native.config.cjs", "--runInBand"]
    run("Captured HTTP contract consumed by real native hooks/UI through mocks",
        [*jest, "--testMatch", "**/tests/synthetic/*.test.tsx"], cwd=mobile, extra=handoff)
    run("Existing native regressions", jest, cwd=mobile)
    run("Device/publication fixtures", [sys.executable, "-B", str(api / "test/run-device-scoping.py")])
    for filename in ["run-alarm-postgres-offline.mjs", "run-alarm-persistence-offline.mjs", "run-alarm-foundation.mjs"]:
        run(filename, [node, str(api / "test" / filename)])
    tests = [api / "test" / f"{name}.test.mjs" for name in [
        "auth-client", "clerk-proxy-bounds", "device-auth", "device-connections",
        "device-ingestion-routing", "publication-security", "schema-migration", "user-authorization"]]
    tests += [mobile / "tests/settings" / f"{name}.test.mjs" for name in [
        "release-check-lock", "release-evidence", "release-prerequisites"]]
    run("Existing offline API/security/Zod/Settings tests", [node, "--test", "--test-concurrency=1", *map(str, tests)])
    run("Offline Raspberry Pi regressions", [sys.executable, "-B", "-m", "unittest", "discover",
        "-s", "devices/raspberry-pi", "-p", "test_*.py", "-v"])
    run("Synthetic migration inspection regressions", [sys.executable, "-B",
        str(api / "reconciliation/validate-inspection-isolated.py")])
    print("\nPASS: synthetic component integration and all permitted regression suites.", flush=True)
    print("NOT A LIVE PIPELINE: production telemetry evaluation/worker and delivery remain unwired.", flush=True)
