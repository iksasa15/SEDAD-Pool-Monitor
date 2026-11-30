"""Offline subprocess-fault tests; no PostgreSQL commands are executed."""
import importlib.util
from pathlib import Path
import subprocess
import sys
from unittest import TestCase, main
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("motor_runner", Path(__file__).with_name("run-motor-postgres-isolated.py"))
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class CleanupTests(TestCase):
    home = Path("/tmp/sedad-motor-repo-synthetic-cleanup")

    def check_cleanup(self, results, preserved, attempted=True, started=True):
        with patch.object(runner.subprocess, "run", side_effect=results) as run, \
                patch.object(runner.shutil, "rmtree") as remove:
            if preserved:
                with self.assertRaisesRegex(runner.CleanupFailure, "preserved"):
                    runner.cleanup_directory(self.home, "fake-pg-ctl", {}, attempted, started)
                remove.assert_not_called()
            else:
                runner.cleanup_directory(self.home, "fake-pg-ctl", {}, attempted, started)
                remove.assert_called_once_with(self.home)
            if attempted:
                self.assertEqual(run.call_count, 2)
                self.assertEqual(run.call_args.args[0][-1], "status")

    def test_confirmed_shutdown_deletes(self):
        self.check_cleanup([subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 3)], False)

    def test_stop_failure_with_running_server_preserves(self):
        self.check_cleanup([subprocess.CalledProcessError(1, []), subprocess.CompletedProcess([], 0)], True)

    def test_stop_timeout_with_running_server_preserves(self):
        self.check_cleanup([subprocess.TimeoutExpired([], 30), subprocess.CompletedProcess([], 0)], True)

    def test_status_timeout_preserves(self):
        self.check_cleanup([subprocess.CompletedProcess([], 0), subprocess.TimeoutExpired([], 10)], True)

    def test_unknown_status_preserves(self):
        self.check_cleanup([subprocess.CompletedProcess([], 0), subprocess.CompletedProcess([], 4)], True)

    def test_unconfirmed_startup_preserves_even_without_pid_yet(self):
        self.check_cleanup([subprocess.CalledProcessError(1, []), subprocess.CompletedProcess([], 3)],
                           True, started=False)

    def test_stop_error_but_independently_confirmed_exit_deletes(self):
        self.check_cleanup([subprocess.CalledProcessError(1, []), subprocess.CompletedProcess([], 3)], False)

    def test_no_start_attempt_can_delete(self):
        self.check_cleanup([], False, attempted=False, started=False)


if __name__ == "__main__":
    main()
