"""OFFLINE DESIGN/CONTRACT TESTS, not verification of the remote UART script.

The repository sender is for /sensor-readings. The reference mapping below
specifies the proposed raw-telemetry adapter, while the HTTP tests exercise
sender.post_reading with its contract boundaries replaced IN MEMORY ONLY.
No production sender, UART script, environment variable or database is changed.
"""

import contextlib
from email.message import Message
import http.client
import io
import json
import math
from pathlib import Path
import re
import socket
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.request

import sender


NUMBER_FIELDS = ("temperature", "tds", "voltage")
NULLABLE_FIELDS = ("distance", "water_depth")
STATUS_FIELDS = (
    "ai_status", "net_status", "temperature_status", "tds_status", "distance_status",
)
REQUIRED_FIELDS = {"deviceId", *NUMBER_FIELDS, *NULLABLE_FIELDS, *STATUS_FIELDS}


def validate_reference_payload(payload):
    """Executable proposed sender validation; deliberately not a live adapter."""
    if not isinstance(payload, dict) or set(payload) != REQUIRED_FIELDS:
        raise sender.SenderError("Missing or unexpected telemetry fields.")
    identity = payload["deviceId"]
    if not isinstance(identity, str) or not identity.strip() or identity != identity.strip():
        raise sender.SenderError("Invalid configured device identity.")
    for field in (*NUMBER_FIELDS, *NULLABLE_FIELDS):
        value = payload[field]
        if value is None and field in NULLABLE_FIELDS:
            continue
        try:
            valid = isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
        except OverflowError:
            valid = False
        if not valid:
            raise sender.SenderError("A required telemetry number is invalid.")
    for field in STATUS_FIELDS:
        value = payload[field]
        # The API defines strings, not a UART status enum. Do not invent one.
        # Fail closed on missing, blank, padded or control-character statuses.
        if (not isinstance(value, str) or not value or value != value.strip()
                or any(ord(char) < 32 or ord(char) == 127 for char in value)):
            raise sender.SenderError("A required telemetry status is invalid.")
    return payload


def reference_uart_mapping(packet, configured_device_id):
    if not isinstance(packet, dict) or packet.get("type") != "sensor":
        raise sender.SenderError("A sensor object is required.")
    if "deviceId" in packet and packet["deviceId"] != configured_device_id:
        raise sender.SenderError("Packet identity conflicts with configured identity.")
    try:
        payload = {key: packet[key] for key in REQUIRED_FIELDS - {"deviceId"}}
    except KeyError:
        raise sender.SenderError("Required UART field is missing.") from None
    return validate_reference_payload({"deviceId": configured_device_id, **payload})


def reference_endpoint(base):
    # Reuse the real sender's HTTPS/credential-free API-base validation.
    legacy = sender.endpoint(base)
    return legacy.removesuffix("/pool/sensor-readings") + "/pool/esp32-telemetry"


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
        self.payload = reference_uart_mapping(self.packet, "synthetic-pi")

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
        # This is reference contract injection, not a modification to sender.py.
        # Production still uses its own legacy validator and legacy endpoint.
        with patch.object(sender, "validate_payload", validate_reference_payload), \
                patch.object(sender, "endpoint", return_value=reference_endpoint(self.base)):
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
        mapped = reference_uart_mapping(raw, "synthetic-pi")
        self.assertEqual(mapped["distance"], 450)  # UART mm: no cm/m conversion.
        self.assertEqual(mapped["water_depth"], 1200)
        self.assertNotIn("salinity", mapped)
        self.assertNotIn("cameraStatus", mapped)
        self.assertEqual(mapped["net_status"], "UNKNOWN")  # No confirmed position inferred.

    def test_reference_fields_and_types_match_current_generated_api_validator(self):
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
                validate_reference_payload({key: value for key, value in self.payload.items() if key != field})
        with self.assertRaises(sender.SenderError):
            validate_reference_payload({**self.payload, "salinity": "Low"})
        for value in (None, [], "packet"):
            with self.subTest(value=value), self.assertRaises(sender.SenderError):
                validate_reference_payload(value)

    def test_numeric_types_and_nonfinite_values_are_rejected_without_coercion(self):
        for field in (*NUMBER_FIELDS, *NULLABLE_FIELDS):
            for value in (True, False, "12.5", [], {}, float("nan"), float("inf"), -float("inf"), 10 ** 400):
                with self.subTest(field=field, kind=type(value).__name__), self.assertRaises(sender.SenderError):
                    validate_reference_payload({**self.payload, field: value})
        for field in NUMBER_FIELDS:
            with self.subTest(field=field), self.assertRaises(sender.SenderError):
                validate_reference_payload({**self.payload, field: None})
        validate_reference_payload({**self.payload, **dict.fromkeys((*NUMBER_FIELDS, *NULLABLE_FIELDS), 0)})

    def test_invalid_status_types_blank_and_control_characters_are_rejected(self):
        for field in STATUS_FIELDS:
            for value in (None, True, 1, [], {}, "", " ", " OK ", "OK\nBAD", "OK\x00BAD"):
                with self.subTest(field=field, kind=type(value).__name__), self.assertRaises(sender.SenderError):
                    validate_reference_payload({**self.payload, field: value})
        # Firmware-specific nonempty strings are preserved, not guessed enums.
        validate_reference_payload({**self.payload, "tds_status": "FUTURE_FIRMWARE_DIAGNOSTIC"})

    def test_uart_identity_is_server_configured_and_invalid_packets_do_not_default(self):
        for value in (None, [], {"type": "ack"}, {**self.packet, "deviceId": "other-pi"}):
            with self.subTest(kind=type(value).__name__), self.assertRaises(sender.SenderError):
                reference_uart_mapping(value, "synthetic-pi")
        for field in REQUIRED_FIELDS - {"deviceId"}:
            incomplete = {key: value for key, value in self.packet.items() if key != field}
            with self.subTest(field=field), self.assertRaises(sender.SenderError):
                reference_uart_mapping(incomplete, "synthetic-pi")
        for identity in ("", " padded ", None, 4):
            with self.subTest(identity=identity), self.assertRaises(sender.SenderError):
                reference_uart_mapping(self.packet, identity)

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

    def test_reference_url_rejects_wrong_endpoint_credentials_and_insecure_urls(self):
        for url in (
            "http://offline-only.invalid/api", self.base + "/pool/sensor-readings",
            self.base + "/pool/esp32-telemetry", self.base + "?credential=synthetic",
            "https://user:synthetic@offline-only.invalid/api",
        ):
            with self.subTest(url=url), self.assertRaises(sender.SenderError):
                reference_endpoint(url)
        self.assertEqual(reference_endpoint(self.base + "/"), self.base + "/pool/esp32-telemetry")

    def test_legacy_sender_remains_legacy_and_cannot_upload_raw_telemetry_unchanged(self):
        self.assertEqual(sender.endpoint(self.base), self.base + "/pool/sensor-readings")
        with self.assertRaises(sender.SenderError):
            sender.validate_payload(self.payload)


if __name__ == "__main__":
    unittest.main()
