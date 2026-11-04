"""Entirely offline fixtures/fake GATT: no Bluetooth, network or saved data."""

import argparse
import asyncio
import contextlib
import io
import json
import struct
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import ble_adapter
from ble_protocol import NotificationDecoder, SERVICE_UUID, TX_UUID


def packet(**changes):
    result = {
        "v": 1, "t": 28.25, "tds": 520.42, "d": 140.0,
        "net": "stopped", "pos": 0.5, "pos_estimated": True, "ack": 0,
        "error": "", "limits": 0, "tds_comp": True, "tds_v": 1.15,
        "temp_status": "OK", "distance_status": "OK", "tds_status": "OK",
        "fw": "SEDAD-MERGED-2.0", "calibration": True,
    }
    result.update(changes)
    return result


def wire(**changes):
    return json.dumps(packet(**changes), separators=(",", ":")).encode() + b"\n"


def chunks(data, size=20):
    return [data[i:i + size] for i in range(0, len(data), size)]


def feed_all(decoder, values):
    return [event for value in values for event in decoder.feed(value)]


def motor_frame(**changes):
    values = dict(motor=1, known=1, limit=0, direction=0, mode=0,
                  speed=100, inverted=0, pos=500, travel=3000)
    values.update(changes)
    return struct.pack("<8BHH", 1, *values.values())


class Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self):
        return self.now


class DecoderTests(unittest.TestCase):
    def test_fragmentation_at_every_boundary_and_one_byte_chunks(self):
        data = wire()
        for split in range(1, len(data)):
            decoder = NotificationDecoder()
            events = feed_all(decoder, (data[:split], data[split:]))
            self.assertEqual([x["type"] for x in events], ["sensor"])
            self.assertEqual(events[0]["raw"], packet())
        self.assertEqual(
            feed_all(NotificationDecoder(), chunks(data, 1))[0]["raw"], packet()
        )

    def test_firmware_twenty_byte_chunks_and_multiple_lines(self):
        events = feed_all(NotificationDecoder(), chunks(wire() + wire(ack=42)))
        self.assertEqual([x["raw"]["ack"] for x in events], [0, 42])

    def test_interleaved_motor_and_text_do_not_corrupt_partial_json(self):
        data = wire()
        events = feed_all(NotificationDecoder(), [
            data[:20], motor_frame(), b"\x02STOP ALL",
            *chunks(data[20:]), motor_frame(motor=4, direction=2, mode=4),
        ])
        self.assertEqual([e["type"] for e in events],
                         ["motor_status", "device_text", "sensor", "motor_status"])
        self.assertEqual(events[2]["raw"], packet())
        self.assertEqual(events[0]["full_travel_ms"], 3000)
        self.assertEqual(events[0]["estimated_position_pct"], 50)
        self.assertFalse(events[0]["physical_position_confirmed"])

    def test_unknown_motor_position_preserves_raw_but_not_claimed_position(self):
        event = NotificationDecoder().feed(motor_frame(known=0, pos=250))[0]
        self.assertEqual(event["raw_position_tenths_pct"], 250)
        self.assertIsNone(event["estimated_position_pct"])

    def test_null_readings_and_diagnostics_preserved_without_zero_fallback(self):
        raw = packet(t=None, tds=None, d=None, pos=None, tds_v=None,
                     tds_comp=False, error="HEARTBEAT_TIMEOUT",
                     temp_status="DS18B20_NOT_FOUND_GPIO2",
                     distance_status="NO_FRESH_RANGE", tds_status="SAMPLING")
        events = feed_all(NotificationDecoder(), chunks(json.dumps(raw).encode() + b"\n"))
        self.assertEqual(events[0]["raw"], raw)
        self.assertEqual(set(events[0]["unavailable_fields"]), {"t", "tds", "d", "tds_v", "pos"})
        self.assertNotIn("salinity", events[0])
        self.assertNotIn("depth", events[0])
        self.assertTrue(events[0]["raw"]["pos_estimated"])

    def test_schema_rejection_and_recovery(self):
        invalid = [
            dict(t="28"), dict(t=True), dict(t=85), dict(t=float("nan")),
            dict(tds=-1), dict(d=0), dict(d=401), dict(pos=50),
            dict(ack=-1), dict(ack=True), dict(limits=16), dict(net="Raised"),
            dict(pos_estimated=False), dict(calibration=None),
            dict(tds_comp="yes"), dict(v=2), dict(v=True), dict(fw="unknown"),
            dict(temp_status=None), dict(error="x" * 129), dict(error="\x1b"),
            dict(extra="unsupported"),
        ]
        for changes in invalid:
            with self.subTest(changes=changes):
                decoder = NotificationDecoder()
                events = feed_all(decoder, chunks(wire(**changes) + wire()))
                self.assertEqual([e["type"] for e in events], ["protocol_error", "sensor"])
        raw = packet()
        del raw["tds"]
        events = feed_all(NotificationDecoder(), chunks(json.dumps(raw).encode() + b"\n"))
        self.assertEqual(events[0]["type"], "protocol_error")

    def test_malformed_json_utf8_duplicates_and_junk_recover(self):
        for invalid in (
            b"{bad}\n", b'{"t":null}\n', b'{"x":"\xff"}\n',
            wire().replace(b'"v":1', b'"v":1,"v":1'),
            wire().replace(b'"t":28.25', b'"t":1e309'),
        ):
            with self.subTest(invalid=invalid[:30]):
                events = feed_all(NotificationDecoder(), chunks(invalid + wire()))
                self.assertEqual([e["type"] for e in events], ["protocol_error", "sensor"])
        events = feed_all(NotificationDecoder(), chunks(b"garbage\n" + wire()))
        self.assertEqual(events[-1]["type"], "sensor")

    def test_binary_validation_does_not_destroy_json(self):
        for bad in (b"\x01", motor_frame(motor=0), motor_frame(pos=1001),
                    motor_frame(speed=0), motor_frame(mode=9),
                    b"\x02\xff", b"\x02" + b"a" * 20):
            decoder = NotificationDecoder()
            events = feed_all(decoder, [wire()[:20], bad, *chunks(wire()[20:])])
            self.assertEqual([e["type"] for e in events], ["protocol_error", "sensor"])

    def test_bounded_buffers_and_recovery_without_newline(self):
        decoder = NotificationDecoder()
        events = feed_all(decoder, [b"{" + b"x" * 499] + [b"x" * 500] * 20)
        self.assertLessEqual(len(decoder.buffer), decoder.max_line)
        self.assertIn("JSON buffer limit exceeded", [e.get("reason") for e in events])
        self.assertEqual(feed_all(decoder, chunks(wire()))[-1]["type"], "sensor")
        self.assertEqual(decoder.feed(b"x" * 513)[0]["reason"], "oversized notification")
        decoder.feed(b'{"v":')
        events = feed_all(decoder, chunks(wire()))
        self.assertEqual(events[0]["reason"], "JSON resynchronized")
        self.assertEqual(events[-1]["type"], "sensor")

    def test_timeout_disconnect_and_new_session_never_join_fragments(self):
        clock = Clock()
        decoder = NotificationDecoder(clock=clock)
        decoder.feed(wire()[:20])
        clock.now = 2
        self.assertEqual(decoder.expire()[0]["type"], "protocol_error")
        self.assertFalse(decoder.buffer)
        decoder.feed(wire()[:20])
        decoder.reset()
        self.assertFalse(decoder.buffer)
        self.assertIsNone(decoder.last_sensor_at)
        events = feed_all(decoder, chunks(wire()[20:] + wire()))
        self.assertEqual(sum(e["type"] == "sensor" for e in events), 1)

    def test_binary_traffic_does_not_keep_sensor_data_fresh(self):
        clock = Clock()
        decoder = NotificationDecoder(clock=clock)
        self.assertEqual(decoder.status(True, 0, 3)["state"], "waiting")
        feed_all(decoder, chunks(wire()))
        self.assertEqual(decoder.status(True, 0, 3)["state"], "receiving")
        clock.now = 4
        decoder.feed(motor_frame())
        self.assertEqual(decoder.status(True, 0, 3)["state"], "stale")
        self.assertEqual(decoder.status(False, 0, 3)["state"], "disconnected")
        feed_all(decoder, chunks(wire(t=None)))
        self.assertEqual(decoder.status(True, 0, 3)["state"], "receiving")

    def test_null_only_valid_packets_do_not_mean_healthy_sensors(self):
        event = feed_all(NotificationDecoder(), chunks(wire(t=None, tds=None, d=None)))[0]
        self.assertEqual(event["unavailable_fields"], ["t", "tds", "d"])
        self.assertIn("not confirmed", event["position_interpretation"])


class TransportTests(unittest.IsolatedAsyncioTestCase):
    async def test_discovery_requires_service_and_handles_ambiguity(self):
        a, b = SimpleNamespace(address="AA"), SimpleNamespace(address="BB")

        class Scanner:
            @staticmethod
            async def discover(**kwargs):
                self.assertEqual(kwargs["service_uuids"], [SERVICE_UUID])
                return {
                    "a": (a, SimpleNamespace(service_uuids=[SERVICE_UUID.upper()])),
                    "b": (b, SimpleNamespace(service_uuids=[SERVICE_UUID])),
                }
        with self.assertRaisesRegex(RuntimeError, "Multiple"):
            await ble_adapter.discover(Scanner, None, 0.1)
        self.assertIs(await ble_adapter.discover(Scanner, "aa", 0.1), a)
        with self.assertRaisesRegex(RuntimeError, "No matching"):
            await ble_adapter.discover(Scanner, "CC", 0.1)

    async def test_receive_only_subscription_disconnect_and_cleanup(self):
        events, calls = [], []
        characteristic = SimpleNamespace(properties=["notify"])

        class Client:
            is_connected = False

            def __init__(self, _device, disconnected_callback, **kwargs):
                self.callback = disconnected_callback
                service = SimpleNamespace(get_characteristic=lambda uuid: characteristic if uuid == TX_UUID else None)
                self.services = SimpleNamespace(get_service=lambda uuid: service if uuid == SERVICE_UUID else None)

            async def connect(self):
                self.is_connected = True
                calls.append("connect")

            async def start_notify(self, target, callback):
                self_test.assertIs(target, characteristic)
                calls.append("subscribe")
                for fragment in chunks(wire()):
                    callback(target, fragment)
                callback(target, b'{"v":')
                asyncio.get_running_loop().call_later(0.01, self.callback, self)

            async def stop_notify(self, uuid):
                self_test.assertEqual(uuid, TX_UUID)
                calls.append("unsubscribe")

            async def disconnect(self):
                calls.append("disconnect")
                self.is_connected = False

            async def write_gatt_char(self, *args, **kwargs):
                raise AssertionError("BLE characteristic writes are forbidden")

            async def write_gatt_descriptor(self, *args, **kwargs):
                raise AssertionError("Direct descriptor writes are forbidden")

        self_test = self
        args = argparse.Namespace(connect_timeout=1, stale_after=3)
        await ble_adapter.receive_session(object(), Client, args, output=events.append)
        self.assertEqual(calls, ["connect", "subscribe", "unsubscribe", "disconnect"])
        self.assertEqual(sum(e["type"] == "sensor" for e in events), 1)
        self.assertEqual(events[-1]["state"], "disconnected")

    async def test_missing_gatt_service_fails_without_subscribing(self):
        calls, events = [], []

        class Client:
            is_connected = False
            services = SimpleNamespace(get_service=lambda _: None)

            def __init__(self, *args, **kwargs):
                pass

            async def connect(self):
                self.is_connected = True

            async def disconnect(self):
                self.is_connected = False
                calls.append("disconnect")

            async def start_notify(self, *args):
                raise AssertionError("must not subscribe to the wrong service")

        with self.assertRaisesRegex(RuntimeError, "missing"):
            await ble_adapter.receive_session(
                object(), Client, argparse.Namespace(connect_timeout=1, stale_after=3),
                output=events.append,
            )
        self.assertEqual(calls, ["disconnect"])
        self.assertEqual(events[-1]["state"], "disconnected")

    async def test_finite_retry_budget_and_backoff_without_hardware(self):
        args = argparse.Namespace(attempts=3, address=None, scan_timeout=1)
        delays = []

        async def unavailable(*args):
            raise RuntimeError("offline test failure")

        async def sleep(delay):
            delays.append(delay)

        with patch.dict("sys.modules", {"bleak": SimpleNamespace(BleakClient=object, BleakScanner=object)}), \
                patch.object(ble_adapter, "discover", side_effect=unavailable) as scan, \
                patch.object(ble_adapter.asyncio, "sleep", side_effect=sleep), \
                patch.object(ble_adapter, "emit"):
            self.assertEqual(await ble_adapter.listen(args), 1)
        self.assertEqual(scan.call_count, 3)
        self.assertEqual(delays, [1, 2])


class CLITests(unittest.TestCase):
    def test_listen_is_opt_in(self):
        with patch.object(ble_adapter, "listen", side_effect=AssertionError("Bluetooth forbidden")), \
                contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as exc:
                ble_adapter.main([])
        self.assertEqual(exc.exception.code, 2)

    def test_nonfinite_timeouts_rejected(self):
        for value in ("nan", "inf", "-1", "0"):
            with self.assertRaises(argparse.ArgumentTypeError):
                ble_adapter.positive_seconds(value)


if __name__ == "__main__":
    unittest.main()
