"""Offline bridge tests: fake serial only, mocked sender, no real credentials."""

import contextlib
import io
import json
import unittest
from unittest.mock import Mock, patch

import esp32_telemetry_sender as sender
import esp32_uart_bridge as bridge


class FakeSerial:
    def __init__(self, chunks):
        self.chunks = list(chunks)
        self.reads = []
        self.closed = False

    def read(self, size):
        self.reads.append(size)
        value = self.chunks.pop(0)
        if isinstance(value, Exception):
            raise value
        return value

    def done(self):
        return not self.chunks

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.closed = True


class UartBridgeTests(unittest.TestCase):
    def setUp(self):
        self.guards = contextlib.ExitStack()
        self.addCleanup(self.guards.close)
        for target in ("socket.create_connection", "socket.getaddrinfo",
                       "socket.socket.connect", "socket.socket.connect_ex",
                       "urllib.request.urlopen", "urllib.request.build_opener",
                       "urllib.request.OpenerDirector.open"):
            self.guards.enter_context(patch(target, side_effect=AssertionError("Network forbidden")))
        self.post = self.guards.enter_context(patch.object(sender, "send_packet"))
        self.emit = Mock()
        self.packet = {
            "type": "sensor", "temperature": 29.5, "tds": 349, "voltage": 1.055,
            "distance": None, "water_depth": None, "ai_status": "NORMAL",
            "net_status": "UNKNOWN", "temperature_status": "OK",
            "tds_status": "SAMPLING", "distance_status": "NO_FRESH_RANGE",
        }
        self.env = {
            "SEDAD_DEVICE_ID": "synthetic-pi",
            "SEDAD_DEVICE_TOKEN": "synthetic-test-credential-" + "x" * 40,
            "SEDAD_API_URL": "https://offline-only.invalid/api",
        }

    def wire(self, packet=None):
        return json.dumps(self.packet if packet is None else packet).encode() + b"\n"

    def run_input(self, chunks, *, send=False, worker=lambda target: target()):
        port = FakeSerial(chunks)
        stats = bridge.run_bridge(
            port, environ=self.env, send=send, stopped=port.done, emit=self.emit,
            start_worker=worker,
        )
        self.assertTrue(all(size == bridge.READ_SIZE for size in port.reads))
        return stats

    def test_default_dry_run_never_sends_or_reads_token_or_url(self):
        class DryEnvironment(dict):
            def get(self, key, default=None):
                if key != "SEDAD_DEVICE_ID":
                    raise AssertionError("Credential lookup forbidden during dry run")
                return super().get(key, default)
        port = FakeSerial([self.wire()])
        stats = bridge.run_bridge(port, environ=DryEnvironment(SEDAD_DEVICE_ID="synthetic-pi"),
                                  stopped=port.done, emit=self.emit)
        self.assertEqual(stats["valid"], 1)
        self.assertFalse(stats["upload_attempted"])
        self.post.assert_not_called()

    def test_fragments_and_timeouts_preserve_complete_packet(self):
        raw = self.wire()
        stats = self.run_input([raw[:20], b"", b"", raw[20:-1], b"", raw[-1:]], send=True)
        self.assertEqual(stats["valid"], 1)
        self.assertEqual(stats["invalid"], 0)
        self.post.assert_called_once()
        packet = self.post.call_args.args[0]
        self.assertEqual(packet, self.packet)
        self.assertIsNone(packet["distance"])
        self.assertIsNone(packet["water_depth"])
        self.assertEqual(self.post.call_args.kwargs["attempts"], 1)
        self.assertEqual(self.post.call_args.kwargs["timeout"], 10)

    def test_each_possible_split_of_utf8_packet_is_reassembled(self):
        packet = {**self.packet, "tds_status": "ÉTAT"}
        raw = (json.dumps(packet, ensure_ascii=False) + "\r\n").encode()
        for split in range(len(raw) + 1):
            with self.subTest(split=split):
                self.post.reset_mock()
                stats = self.run_input([raw[:split], b"", raw[split:]], send=True)
                self.assertEqual(stats["valid"], 1)
                self.assertEqual(self.post.call_args.args[0], packet)

    def test_multiple_packets_in_one_read_only_one_upload(self):
        stats = self.run_input([self.wire() * 3], send=True)
        self.assertEqual(stats["valid"], 3)
        self.assertTrue(stats["upload_confirmed"])
        self.post.assert_called_once()

    def test_status_ack_and_unknown_non_sensor_packets_are_ignored(self):
        ignored = b'{"type":"status"}\n{"type":"ack"}\n{"type":"other"}\n'
        stats = self.run_input([ignored, self.wire()], send=True)
        self.assertEqual(stats["ignored"], 3)
        self.assertEqual(stats["valid"], 1)
        self.post.assert_called_once()

    def test_malformed_json_nonobjects_duplicates_and_invalid_utf8_recover(self):
        invalid = b'not-json\n[]\nnull\n{"type":"sensor","type":"status"}\n\xff\n'
        stats = self.run_input([invalid, self.wire()], send=True)
        self.assertEqual(stats["invalid"], 5)
        self.assertEqual(stats["valid"], 1)
        self.post.assert_called_once()

    def test_missing_fields_invalid_numbers_and_diagnostics_do_not_consume_send_latch(self):
        invalid = []
        for field in sender.REQUIRED_FIELDS - {"deviceId"}:
            invalid.append(self.wire({key: value for key, value in self.packet.items() if key != field}))
        for change in ({"tds": float("nan")}, {"temperature": float("inf")},
                       {"voltage": True}, {"temperature_status": None},
                       {"tds_status": ""}, {"distance_status": 4},
                       {"deviceId": "untrusted-pi"}):
            invalid.append(self.wire({**self.packet, **change}))
        stats = self.run_input([*invalid, self.wire()], send=True)
        self.assertEqual(stats["invalid"], len(invalid))
        self.assertEqual(stats["valid"], 1)
        self.post.assert_called_once()

    def test_original_numbers_and_units_reach_sender_without_conversions(self):
        self.packet.update(distance=450, water_depth=1200, temperature=0, tds=0)
        self.run_input([self.wire()], send=True)
        self.assertEqual(self.post.call_args.args[0], self.packet)

    def test_partial_packet_without_newline_is_never_uploaded(self):
        stats = self.run_input([self.wire()[:-1], b"", b""], send=True)
        self.assertEqual(stats["valid"], 0)
        self.post.assert_not_called()

    def test_oversized_line_is_bounded_and_discarded_until_next_newline(self):
        lines = bridge.LineBuffer(limit=8)
        events = list(lines.feed(b"x" * 100))
        self.assertEqual(events, [None])
        self.assertLessEqual(len(lines.pending), 8)
        self.assertEqual(list(lines.feed(b"tail\nok\n")), [b"ok"])
        self.assertFalse(lines.discarding)
        stats = self.run_input([b"x" * sender.MAX_RESPONSE, b"x", b"tail\n", self.wire()], send=True)
        self.assertEqual(stats["invalid"], 1)
        self.assertEqual(stats["valid"], 1)
        self.post.assert_called_once()

    def test_failed_or_ambiguous_upload_never_retries_and_monitoring_continues(self):
        secret = self.env["SEDAD_DEVICE_TOKEN"]
        for error in (sender.SenderError(secret, 3), sender.SenderError(secret, 5),
                      TimeoutError(secret), RuntimeError(secret)):
            with self.subTest(kind=type(error).__name__):
                self.post.reset_mock()
                self.emit.reset_mock()
                self.post.side_effect = error
                stats = self.run_input([self.wire(), b"", self.wire()], send=True)
                self.assertEqual(stats["valid"], 2)
                self.assertFalse(stats["upload_confirmed"])
                self.post.assert_called_once()
                self.assertNotIn(secret, str(self.emit.call_args_list))

    def test_pending_upload_does_not_block_uart_and_cannot_schedule_another(self):
        jobs = []
        stats = self.run_input([self.wire(), b"", self.wire()], send=True, worker=jobs.append)
        self.assertEqual(stats["valid"], 2)
        self.assertEqual(len(jobs), 1)
        self.post.assert_not_called()
        self.assertFalse(stats["upload_confirmed"])
        self.assertIn("save outcome unconfirmed", str(self.emit.call_args_list))
        jobs[0]()  # Still mocked: no thread, network or hardware.
        self.post.assert_called_once()

    def test_worker_start_failure_does_not_retry_or_stop_reading(self):
        worker = Mock(side_effect=RuntimeError(self.env["SEDAD_DEVICE_TOKEN"]))
        stats = self.run_input([self.wire(), self.wire()], send=True, worker=worker)
        self.assertEqual(stats["valid"], 2)
        worker.assert_called_once()
        self.post.assert_not_called()
        self.assertNotIn(self.env["SEDAD_DEVICE_TOKEN"], str(self.emit.call_args_list))

    def test_disconnect_is_reported_without_printing_exception_or_partial_data(self):
        secret = self.env["SEDAD_DEVICE_TOKEN"]
        stats = self.run_input([b'{"type":', OSError(secret)], send=True)
        self.assertEqual(stats["valid"], 0)
        self.assertNotIn(secret, str(self.emit.call_args_list))
        self.assertIn("disconnected", str(self.emit.call_args_list))
        self.post.assert_not_called()

    def test_fake_serial_cli_defaults_and_closes_port_without_uart_writes(self):
        port = FakeSerial([self.wire()])
        factory = Mock(return_value=port)
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(bridge.main([], {"SEDAD_DEVICE_ID": "synthetic-pi"},
                                         serial_factory=factory, stopped=port.done), 0)
        factory.assert_called_once_with(port="/dev/serial0", baudrate=115200, bytesize=8,
                                        parity="N", stopbits=1, timeout=1)
        self.assertTrue(port.closed)
        self.post.assert_not_called()

    def test_explicit_send_cli_uses_worker_and_mocked_sender_only(self):
        port = FakeSerial([self.wire(), self.wire()])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(bridge.main(["--send"], self.env, serial_factory=Mock(return_value=port),
                                         stopped=port.done, start_worker=lambda target: target()), 0)
        self.assertTrue(port.closed)
        self.post.assert_called_once()

    def test_invalid_configuration_does_not_open_serial(self):
        for env, args in (({}, []), ({"SEDAD_DEVICE_ID": "synthetic-pi"}, ["--send"])):
            factory = Mock()
            with self.subTest(args=args), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(bridge.main(args, env, serial_factory=factory), 2)
            factory.assert_not_called()


if __name__ == "__main__":
    unittest.main()
