"""Offline tests of the actual raw ESP32 sender; sockets and DNS are blocked."""

import contextlib
from email.message import Message
import http.client
import io
import json
from pathlib import Path
import re
import socket
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.request

import esp32_telemetry_sender as sender
import sender as legacy_sender
from esp32_telemetry_sender import (
    NUMBER_FIELDS, NULLABLE_FIELDS, STATUS_FIELDS, REQUIRED_FIELDS,
    validate_payload, map_uart_packet, endpoint,
)


class Esp32TelemetryContractTests(unittest.TestCase):
    def setUp(self):
        self.guards = contextlib.ExitStack()
        self.addCleanup(self.guards.close)
        # Every network entry point used by urllib is blocked. Mock.open below
        # is the only transport allowed by this suite; even DNS is forbidden.
        for target in (
            "socket.create_connection", "socket.getaddrinfo",
            "socket.socket.connect", "socket.socket.connect_ex",
            "urllib.request.urlopen", "urllib.request.build_opener",
            "urllib.request.OpenerDirector.open",
        ):
            self.guards.enter_context(patch(
                target, side_effect=AssertionError("Real network access is forbidden"),
            ))
        self.base = "https://offline-only.invalid/api"
        self.credential = "synthetic-test-credential-" + "x" * 40
        self.packet = {
            "type": "sensor", "temperature": 29.5, "tds": 349, "voltage": 1.055,
            "distance": None, "water_depth": None, "ai_status": "NORMAL",
            "net_status": "UNKNOWN", "temperature_status": "OK",
            "tds_status": "SAMPLING", "distance_status": "NO_FRESH_RANGE",
        }
        self.payload = map_uart_packet(self.packet, "synthetic-pi")

    def response(self, *, status=201, content_type="application/json", raw=None):
        headers = Message()
        headers["Content-Type"] = content_type
        response = Mock(status=status, headers=headers)
        response.read.return_value = raw if raw is not None else json.dumps({
            **self.payload, "id": "synthetic-reading", "recordedAt": "2026-11-17T10:00:00Z",
        }).encode()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        return response

    def post(self, opener, *, payload=None, attempts=1, sleep=None):
        return sender.post_reading(
            self.base, self.payload if payload is None else payload,
            self.credential, opener=opener, timeout=7,
            attempts=attempts, sleep=sleep or Mock(),
        )

    def test_exact_mapping_preserves_original_units_nulls_and_all_diagnostics(self):
        self.assertEqual(set(self.payload), REQUIRED_FIELDS)
        self.assertNotIn("type", self.payload)
        for field in REQUIRED_FIELDS - {"deviceId"}:
            self.assertEqual(self.payload[field], self.packet[field])
        self.assertIsNone(self.payload["distance"])
        self.assertIsNone(self.payload["water_depth"])
        raw = {**self.packet, "distance": 450, "water_depth": 1200}
        mapped = map_uart_packet(raw, "synthetic-pi")
        self.assertEqual(mapped["distance"], 450)  # UART mm: no cm/m conversion.
        self.assertEqual(mapped["water_depth"], 1200)
        self.assertNotIn("salinity", mapped)
        self.assertNotIn("cameraStatus", mapped)
        self.assertEqual(mapped["net_status"], "UNKNOWN")  # No confirmed position inferred.

    def test_module_fields_and_types_match_current_generated_api_validator(self):
        # Read source only; never import the server, database or environment.
        root = Path(__file__).resolve().parents[2]
        source = (root / "lib/api-zod/src/generated/api.ts").read_text()
        body = source.split("export const CreateEsp32TelemetryBody = zod.object({", 1)[1].split("\n})", 1)[0]
        definitions = dict(re.findall(r'"(\w+)": ([^\n]+)', body))
        self.assertEqual(set(definitions), REQUIRED_FIELDS)
        for field in NUMBER_FIELDS:
            self.assertEqual(definitions[field].rstrip(","), "zod.number()")
        for field in NULLABLE_FIELDS:
            self.assertEqual(definitions[field].rstrip(","), "zod.number().nullable()")
        for field in STATUS_FIELDS:
            self.assertEqual(definitions[field].rstrip(","), "zod.string()")
        self.assertEqual(definitions["deviceId"].rstrip(","), "zod.string().min(1)")

    def test_every_field_is_required_and_extra_backend_fields_are_rejected(self):
        for field in REQUIRED_FIELDS:
            with self.subTest(field=field), self.assertRaises(sender.SenderError):
                validate_payload({key: value for key, value in self.payload.items() if key != field})
        with self.assertRaises(sender.SenderError):
            validate_payload({**self.payload, "salinity": "Low"})
        for value in (None, [], "packet"):
            with self.subTest(value=value), self.assertRaises(sender.SenderError):
                validate_payload(value)

    def test_numeric_types_and_nonfinite_values_are_rejected_without_coercion(self):
        for field in (*NUMBER_FIELDS, *NULLABLE_FIELDS):
            for value in (True, False, "12.5", [], {}, float("nan"), float("inf"), -float("inf"), 10 ** 400):
                with self.subTest(field=field, kind=type(value).__name__), self.assertRaises(sender.SenderError):
                    validate_payload({**self.payload, field: value})
        for field in NUMBER_FIELDS:
            with self.subTest(field=field), self.assertRaises(sender.SenderError):
                validate_payload({**self.payload, field: None})
        validate_payload({**self.payload, **dict.fromkeys((*NUMBER_FIELDS, *NULLABLE_FIELDS), 0)})

    def test_invalid_status_types_blank_and_control_characters_are_rejected(self):
        for field in STATUS_FIELDS:
            for value in (None, True, 1, [], {}, "", " ", " OK ", "OK\nBAD", "OK\x00BAD"):
                with self.subTest(field=field, kind=type(value).__name__), self.assertRaises(sender.SenderError):
                    validate_payload({**self.payload, field: value})
        # Firmware-specific nonempty strings are preserved, not guessed enums.
        validate_payload({**self.payload, "tds_status": "FUTURE_FIRMWARE_DIAGNOSTIC"})

    def test_uart_identity_is_server_configured_and_invalid_packets_do_not_default(self):
        for value in (None, [], {"type": "ack"}, {**self.packet, "deviceId": "other-pi"}):
            with self.subTest(kind=type(value).__name__), self.assertRaises(sender.SenderError):
                map_uart_packet(value, "synthetic-pi")
        for field in REQUIRED_FIELDS - {"deviceId"}:
            incomplete = {key: value for key, value in self.packet.items() if key != field}
            with self.subTest(field=field), self.assertRaises(sender.SenderError):
                map_uart_packet(incomplete, "synthetic-pi")
        for identity in ("", " padded ", None, 4):
            with self.subTest(identity=identity), self.assertRaises(sender.SenderError):
                map_uart_packet(self.packet, identity)

    def test_exact_post_endpoint_header_timeout_and_json_nulls(self):
        opener = Mock()
        opener.open.return_value = self.response()
        self.post(opener)
        opener.open.assert_called_once()
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, self.base + "/pool/esp32-telemetry")
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(opener.open.call_args.kwargs, {"timeout": 7})
        headers = {name.lower(): value for name, value in request.header_items()}
        self.assertEqual(headers["x-sedad-device-token"], self.credential)
        self.assertEqual(headers["content-type"], "application/json")
        self.assertNotIn("authorization", headers)  # Device token is not Clerk sign-in.
        self.assertEqual(json.loads(request.data), self.payload)
        self.assertIn(b'"distance": null', request.data)
        self.assertIn(b'"water_depth": null', request.data)

    def test_invalid_payload_is_rejected_before_transport(self):
        opener = Mock()
        with self.assertRaises(sender.SenderError):
            self.post(opener, payload={**self.payload, "tds": float("nan")})
        opener.open.assert_not_called()

    def test_http_auth_errors_are_terminal_sanitized_and_never_retried(self):
        for status in (401, 403):
            opener, sleep = Mock(), Mock()
            opener.open.side_effect = urllib.error.HTTPError(
                self.base, status, self.credential, {}, io.BytesIO(self.credential.encode()),
            )
            with self.subTest(status=status), self.assertRaises(sender.SenderError) as caught:
                self.post(opener, attempts=4, sleep=sleep)
            self.assertIn(str(status), str(caught.exception))
            self.assertNotIn(self.credential, str(caught.exception))
            self.assertEqual(opener.open.call_count, 1)
            sleep.assert_not_called()

    def test_redirects_are_never_followed_or_retried(self):
        for status in (301, 302, 303, 307, 308):
            opener, sleep = Mock(), Mock()
            opener.open.side_effect = urllib.error.HTTPError(
                self.base, status, "redirect", {"Location": "https://elsewhere.invalid"}, None,
            )
            with self.subTest(status=status), self.assertRaises(sender.SenderError):
                self.post(opener, attempts=4, sleep=sleep)
            self.assertEqual(opener.open.call_count, 1)
            sleep.assert_not_called()
            self.assertIsNone(sender.NoRedirect().redirect_request(
                Mock(), Mock(), status, "", {}, "https://elsewhere.invalid",
            ))

    def test_timeouts_and_ambiguous_delivery_failures_never_retry(self):
        for failure in (
            TimeoutError(self.credential), socket.timeout(self.credential),
            urllib.error.URLError(TimeoutError(self.credential)),
            ConnectionResetError(self.credential),
            http.client.RemoteDisconnected(self.credential),
            urllib.error.HTTPError(self.base, 500, self.credential, {}, None),
            urllib.error.HTTPError(self.base, 503, self.credential, {}, None),
        ):
            opener, sleep = Mock(), Mock()
            opener.open.side_effect = failure
            with self.subTest(kind=type(failure).__name__), self.assertRaises(sender.SenderError) as caught:
                self.post(opener, attempts=4, sleep=sleep)
            self.assertNotIn(self.credential, str(caught.exception))
            self.assertEqual(opener.open.call_count, 1)
            sleep.assert_not_called()

    def test_response_read_failure_is_ambiguous_and_not_retried(self):
        opener, sleep = Mock(), Mock()
        response = self.response()
        response.read.side_effect = TimeoutError(self.credential)
        opener.open.return_value = response
        with self.assertRaises(sender.SenderError):
            self.post(opener, attempts=4, sleep=sleep)
        self.assertEqual(opener.open.call_count, 1)
        sleep.assert_not_called()

    def test_one_attempt_mode_never_retries_even_pre_delivery_failures(self):
        for failure in (
            urllib.error.URLError(socket.gaierror()),
            urllib.error.URLError(ConnectionRefusedError()),
            urllib.error.HTTPError(self.base, 429, "rate limit", {}, None),
        ):
            opener, sleep = Mock(), Mock()
            opener.open.side_effect = failure
            with self.subTest(kind=type(failure).__name__), self.assertRaises(sender.SenderError):
                self.post(opener, sleep=sleep)
            self.assertEqual(opener.open.call_count, 1)
            sleep.assert_not_called()

    def test_optional_retry_budget_is_bounded_and_uses_backoff(self):
        for failure in (
            urllib.error.URLError(socket.gaierror()),
            urllib.error.URLError(ConnectionRefusedError()),
            urllib.error.HTTPError(self.base, 429, "", {}, None),
        ):
            opener, sleep = Mock(), Mock()
            opener.open.side_effect = failure
            with self.subTest(kind=type(failure).__name__), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(sender.SenderError):
                    self.post(opener, attempts=4, sleep=sleep)
            self.assertEqual(opener.open.call_count, 4)
            self.assertEqual([call.args[0] for call in sleep.call_args_list], [0.5, 1, 2])

    def test_invalid_confirmation_or_html_cannot_report_success(self):
        for response in (
            self.response(status=200, content_type="text/html", raw=b"login"),
            self.response(content_type="text/html", raw=b"login"),
            self.response(raw=b"not json"), self.response(raw=b"{}"),
            self.response(raw=b"x" * (sender.MAX_RESPONSE + 1)),
            self.response(raw=json.dumps({**self.payload, "id": "r", "recordedAt": "t", "tds": 999}).encode()),
        ):
            opener = Mock()
            opener.open.return_value = response
            with self.subTest(status=response.status), self.assertRaises(sender.SenderError):
                self.post(opener)
            self.assertEqual(opener.open.call_count, 1)

    def test_environment_binding_calls_actual_sender_with_synthetic_credentials(self):
        opener = Mock()
        opener.open.return_value = self.response()
        env = {
            "SEDAD_DEVICE_ID": "synthetic-pi", "SEDAD_DEVICE_TOKEN": self.credential,
            "SEDAD_API_URL": self.base,
        }
        saved = sender.send_packet(self.packet, environ=env, opener=opener)
        self.assertEqual(saved["id"], "synthetic-reading")
        request = opener.open.call_args.args[0]
        self.assertEqual(json.loads(request.data)["deviceId"], env["SEDAD_DEVICE_ID"])
        self.assertEqual(request.get_header("X-sedad-device-token"), self.credential)
        self.assertEqual(request.full_url, self.base + "/pool/esp32-telemetry")

    def test_invalid_configuration_and_limits_never_open_transport(self):
        env = {
            "SEDAD_DEVICE_ID": "synthetic-pi", "SEDAD_DEVICE_TOKEN": self.credential,
            "SEDAD_API_URL": self.base,
        }
        for key in env:
            opener = Mock()
            with self.subTest(missing=key), self.assertRaises(sender.SenderError):
                sender.send_packet(self.packet, environ={k: v for k, v in env.items() if k != key}, opener=opener)
            opener.open.assert_not_called()
        for token in (None, "", 12, "short", "x" * 4097, " " + self.credential,
                      self.credential + "\r\n", "é" * 64):
            opener = Mock()
            with self.subTest(kind=type(token).__name__), self.assertRaises(sender.SenderError):
                sender.post_reading(self.base, self.payload, token, opener=opener)
            opener.open.assert_not_called()
        for options in ({"timeout": 0}, {"timeout": 31}, {"timeout": float("nan")},
                        {"timeout": float("inf")}, {"timeout": True}, {"attempts": 0},
                        {"attempts": 5}, {"attempts": True}, {"attempts": 1.5}):
            opener = Mock()
            with self.subTest(options=options), self.assertRaises(sender.SenderError):
                sender.post_reading(self.base, self.payload, self.credential, opener=opener, **options)
            opener.open.assert_not_called()

    def test_actual_opener_disables_redirects_and_ambient_proxy_discovery(self):
        opener = Mock()
        opener.open.return_value = self.response()
        with patch("urllib.request.build_opener", return_value=opener) as factory:
            sender.post_reading(self.base, self.payload, self.credential)
        handlers = factory.call_args.args
        self.assertTrue(any(isinstance(handler, sender.NoRedirect) for handler in handlers))
        self.assertTrue(any(isinstance(handler, urllib.request.ProxyHandler) and handler.proxies == {}
                            for handler in handlers))
        opener.open.assert_called_once()

    def test_strict_packet_parser_rejects_duplicate_keys_nonfinite_and_oversized_json(self):
        self.assertEqual(sender.parse_packet(json.dumps(self.packet)), self.packet)
        for raw in (b'{"tds":1,"tds":2}', b'{"tds":NaN}', b'{"tds":Infinity}',
                    b'{"tds":-Infinity}', b"\xff", b"{", b"x" * (sender.MAX_RESPONSE + 1)):
            with self.subTest(raw_length=len(raw)), self.assertRaises(sender.SenderError):
                sender.parse_packet(raw)
        # Legal JSON 1e400 becomes infinity in Python: mapping must still reject it.
        raw = json.dumps(self.packet).replace('"tds": 349', '"tds": 1e400')
        with self.assertRaises(sender.SenderError):
            map_uart_packet(sender.parse_packet(raw), "synthetic-pi")

    def test_confirmation_requires_nullable_keys_valid_time_and_exact_types(self):
        confirmed = {**self.payload, "id": "saved", "recordedAt": "2026-11-17T10:00:00Z"}
        missing_null = {key: value for key, value in confirmed.items() if key != "distance"}
        for value in (missing_null, {**confirmed, "recordedAt": "not-a-date"},
                      {**confirmed, "recordedAt": "2026-11-17T10:00:00"},
                      {**confirmed, "voltage": True}, {**confirmed, "id": ""}):
            opener = Mock()
            opener.open.return_value = self.response(raw=json.dumps(value).encode())
            with self.subTest(keys=set(value)), self.assertRaises(sender.SenderError):
                self.post(opener, attempts=4)
            self.assertEqual(opener.open.call_count, 1)

    def test_default_cli_is_offline_and_does_not_even_read_device_token(self):
        class OfflineEnvironment(dict):
            def get(self, key, default=None):
                if key != "SEDAD_DEVICE_ID":
                    raise AssertionError("Dry run must not access credentials or API URL")
                return super().get(key, default)
        output = io.StringIO()
        with patch.object(sender.Path, "open", return_value=io.BytesIO(json.dumps(self.packet).encode())), \
                contextlib.redirect_stdout(output):
            self.assertEqual(sender.main(["--packet-file", "fixture.json"],
                                        OfflineEnvironment(SEDAD_DEVICE_ID="synthetic-pi")), 0)
        self.assertIn("OFFLINE", output.getvalue())
        self.assertNotIn(self.credential, output.getvalue())
        self.assertNotIn("synthetic-pi", output.getvalue())

    def test_send_cli_uses_actual_module_and_confirms_once_without_printing_values(self):
        opener = Mock()
        opener.open.return_value = self.response()
        output = io.StringIO()
        env = {"SEDAD_DEVICE_ID": "synthetic-pi", "SEDAD_DEVICE_TOKEN": self.credential,
               "SEDAD_API_URL": self.base}
        with patch.object(sender.Path, "open", return_value=io.BytesIO(json.dumps(self.packet).encode())), \
                contextlib.redirect_stdout(output):
            self.assertEqual(sender.main(["--packet-file", "fixture.json", "--send"], env, opener=opener), 0)
        opener.open.assert_called_once()
        self.assertIn("confirmed one", output.getvalue())
        self.assertNotIn(self.credential, output.getvalue())
        self.assertNotIn("synthetic-pi", output.getvalue())

    def test_send_cli_sanitizes_remote_errors_without_logging_server_body(self):
        opener = Mock()
        opener.open.side_effect = urllib.error.HTTPError(
            self.base, 401, self.credential, {}, io.BytesIO(self.credential.encode()),
        )
        output = io.StringIO()
        env = {"SEDAD_DEVICE_ID": "synthetic-pi", "SEDAD_DEVICE_TOKEN": self.credential,
               "SEDAD_API_URL": self.base}
        with patch.object(sender.Path, "open", return_value=io.BytesIO(json.dumps(self.packet).encode())), \
                contextlib.redirect_stderr(output):
            self.assertEqual(sender.main(["--packet-file", "fixture.json", "--send"], env, opener=opener), 3)
        self.assertIn("401", output.getvalue())
        self.assertNotIn(self.credential, output.getvalue())
        opener.open.assert_called_once()

    def test_url_rejects_wrong_endpoint_credentials_and_insecure_urls(self):
        for url in (
            "http://offline-only.invalid/api", self.base + "/pool/sensor-readings",
            self.base + "/pool/esp32-telemetry", self.base + "?credential=synthetic",
            "https://user:synthetic@offline-only.invalid/api",
        ):
            with self.subTest(url=url), self.assertRaises(sender.SenderError):
                endpoint(url)
        self.assertEqual(endpoint(self.base + "/"), self.base + "/pool/esp32-telemetry")

    def test_legacy_sender_remains_legacy_and_cannot_upload_raw_telemetry_unchanged(self):
        self.assertEqual(legacy_sender.endpoint(self.base), self.base + "/pool/sensor-readings")
        with self.assertRaises(legacy_sender.SenderError):
            legacy_sender.validate_payload(self.payload)


if __name__ == "__main__":
    unittest.main()
