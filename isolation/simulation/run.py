#!/usr/bin/env python3
"""Creates ONLY owned, socket-only disposable infrastructure. No target options."""
import hashlib
import json
import os
from pathlib import Path
import pwd
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile


def cleanup(home, pg_ctl, env, attempted, started):
    if attempted:
        try:
            subprocess.run([pg_ctl, "-D", str(home / "data"), "-m", "immediate", "-w", "stop"],
                           cwd=home, env=env, capture_output=True, check=False, timeout=30)
        except (OSError, subprocess.SubprocessError):
            pass
        try:
            status = subprocess.run([pg_ctl, "-D", str(home / "data"), "status"],
                                    cwd=home, env=env, capture_output=True, timeout=10)
            stopped = status.returncode == 3
        except (OSError, subprocess.SubprocessError):
            stopped = False
        if not stopped or not started:
            raise RuntimeError(f"UNCONFIRMED_SHUTDOWN: preserved private directory {home}")
    shutil.rmtree(home)


def run():
    if len(sys.argv) != 1:
        raise SystemExit("No targets, URLs, credentials, production modes or extra arguments are accepted.")
    project = Path(__file__).resolve().parents[2]
    here = Path(__file__).resolve().parent
    tools = {name: shutil.which(name) for name in ("initdb", "pg_ctl", "createdb", "psql", "node")}
    if not all(tools.values()):
        raise SystemExit("Private local tools missing; no external fallback.")
    # Resolve existing installed tools, without installing packages or invoking pnpm.
    jest = (project / "artifacts/mobile/node_modules/jest/bin/jest.js").resolve()
    if not jest.is_file():
        raise SystemExit("Existing mobile test dependency unavailable; stopped before provisioning.")
    home = Path(tempfile.mkdtemp(prefix="sedad-integration-"))
    home.chmod(0o700)
    outputs = project / "generated-artifacts"
    outputs.mkdir(exist_ok=True)
    evidence = Path(tempfile.mkdtemp(prefix="isolated-environment-", dir=outputs))
    evidence.chmod(0o700)
    # Never copy os.environ: no DB URLs, PG*, Clerk, Expo, proxies or cloud credentials.
    env = {"PATH": os.environ.get("PATH", os.defpath), "HOME": str(home),
           "NODE_ENV": "test", "BABEL_ENV": "test", "LANG": "C.UTF-8"}
    attempted = started = False
    results = []

    def interrupted(_signal, _frame):
        raise SystemExit("Interrupted; checking only the owned disposable cluster.")
    signal.signal(signal.SIGTERM, interrupted)

    def command(label, args, child_env=None, timeout=90):
        result = subprocess.run(args, cwd=home, env=env if child_env is None else child_env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
        (evidence / f"{label}.log").write_bytes(result.stdout)
        results.append({"check": label, "exit": result.returncode})
        print(f"{label}: {'PASS' if result.returncode == 0 else 'FAIL'}", flush=True)
        if result.returncode:
            raise RuntimeError(f"{label} failed; see {evidence / (label + '.log')}")
        return result
    try:
        (home / "socket").mkdir(mode=0o700)
        token = secrets.token_hex(32)
        owner = pwd.getpwuid(os.getuid()).pw_name
        target = {"marker": "sedad-integration-private-v1", "root": str(home),
                  "host": str(home / "socket"), "port": 5432, "owner": owner,
                  "database": "sedad_integration_disposable", "token": token}
        manifest = home / "target.json"
        manifest.write_text(json.dumps(target))
        manifest.chmod(0o600)
        child_env = {**env, "SEDAD_ISOLATION_TARGET": str(manifest)}
        # Poison checks run before any PG process, connection or listener.
        for key in ["DATABASE_URL", "PGHOST", "PGPASSWORD", "CLERK_SECRET_KEY",
                    "REPLIT_DEPLOYMENT", "HTTPS_PROXY", "EXPO_PUBLIC_DOMAIN"]:
            rejected = command(f"reject-{key.lower()}", [tools["node"], str(here / "environment-check.mjs")],
                               {**child_env, key: "synthetic-forbidden-value"})
            if key.encode() not in rejected.stdout:
                raise RuntimeError("Negative environment check did not identify its injected key.")
        command("reject-production", [tools["node"], str(here / "environment-check.mjs")],
                {**child_env, "NODE_ENV": "production"})
        command("reject-missing-target", [tools["node"], str(here / "environment-check.mjs")], env)
        command("init-private-cluster", [tools["initdb"], "-D", str(home / "data"), "-U", owner,
                "--auth-local=trust", "--auth-host=reject", "--encoding=UTF8", "--no-locale"], timeout=30)
        attempted = True
        command("start-private-cluster", [tools["pg_ctl"], "-D", str(home / "data"),
                "-l", str(home / "postgres.log"), "-o",
                f"-h '' -k {home / 'socket'} -p 5432 -c unix_socket_permissions=0700",
                "-w", "start"], timeout=30)
        started = True
        pg = ["-h", str(home / "socket"), "-p", "5432", "-U", owner]
        command("create-private-database", [tools["createdb"], *pg, target["database"]], timeout=15)
        # Generated hex-only token, fixed DB name; never operational migration SQL.
        command("mark-private-database", [tools["psql"], *pg, "-d", target["database"],
                "-X", "-v", "ON_ERROR_STOP=1", "-c",
                f"COMMENT ON DATABASE sedad_integration_disposable IS 'sedad-integration-private-v1:{token}'"],
                timeout=15)
        # node:test also runs directly. Avoid the --test child process adding
        # environment variables outside our deliberately exact allowlist.
        command("api-isolation", [tools["node"], str(here / "api.test.mjs")],
                child_env, timeout=90)
        # Mobile receives NO database target or credentials at all.
        command("mobile-isolation", [tools["node"], str(jest), "--config",
                str(here / "mobile/jest.config.cjs"), "--runInBand", "--no-cache"], env, timeout=90)
    finally:
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        cleaned = False
        try:
            cleanup(home, tools["pg_ctl"], env, attempted, started)
            cleaned = True
        finally:
            (evidence / "results.json").write_text(json.dumps({
                "checks": results, "privateClusterRemoved": cleaned,
                "featuresImplemented": [], "operationalTargetsAllowed": False,
            }, indent=2) + "\n")
            files = sorted(p for p in evidence.iterdir() if p.is_file())
            (evidence / "SHA256SUMS").write_text("".join(
                f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in files))
            print(f"Evidence: {evidence.relative_to(project)}", flush=True)
            print(f"Private cluster shutdown/removal confirmed: {cleaned}", flush=True)


if __name__ == "__main__":
    run()
