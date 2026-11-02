import contextlib
from email.message import Message
import io
import json
import socket
import unittest
from unittest.mock import Mock, patch
import urllib.error

import sender


class SenderTests(unittest.TestCase):
    def setUp(self):
        self.payload = sender.build_payload("test-pi", True, None)
        self.base = "https://never-contact.invalid/api"
        self.secret = "synthetic-device-token-" + "x" * 32

    def response(self, status=201, content_type="application/json", raw=None):
        headers = Message()
        headers["Content-Type"] = content_type
        response = Mock(status=status, headers=headers)
        response.read.return_value = raw if raw is not None else json.dumps({
            **self.payload, "id": "synthetic-reading", "recordedAt": "2026-11-02T00:00:00Z"
        }).encode()
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        return response

    def post(self, opener, **kwargs):
        return sender.post_reading(self.base, self.payload, self.secret, opener=opener, **kwargs)

    def test_dry_run_is_offline_without_token_or_url_and_labels_simulation(self):
        out = io.StringIO()
        with patch.object(sender.urllib.request, "build_opener", side_effect=AssertionError("network forbidden")), contextlib.redirect_stdout(out):
            self.assertEqual(sender.main(["--simulate", "--dry-run"], {"SEDAD_DEVICE_ID": "test-pi"}), 0)
        self.assertIn("SIMULATED", out.getvalue())
        self.assertNotIn("test-pi", out.getvalue())
        self.assertIn("Payload valid", out.getvalue())

    def test_default_mode_is_dry_run(self):
        with patch.object(sender, "post_reading", side_effect=AssertionError("send forbidden")), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(sender.main(["--simulate"], {"SEDAD_DEVICE_ID": "test-pi"}), 0)

    def test_simulated_upload_is_blocked_before_network(self):
        with patch.object(sender, "post_reading") as post, contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(sender.main(["--simulate", "--send"], {"SEDAD_DEVICE_ID": "test-pi"}), 2)
            post.assert_not_called()

    def test_bounds_and_enums_match_api(self):
        for changes in (
            {"temperature": -11}, {"temperature": 61}, {"temperature": float("nan")},
            {"temperature": True}, {"depth": float("inf")}, {"depth": -0.1},
            {"depth": 10.1}, {"salinity": "low"}, {"salinity": 3500},
            {"cameraStatus": "Streaming"}, {"safetyNetStatus": "Online"},
            {"recordedAt": "invented"}, {"deviceId": ""},
        ):
            with self.subTest(changes=changes), self.assertRaises(sender.SenderError):
                sender.validate_payload({**self.payload, **changes})
        sender.validate_payload({**self.payload, "temperature": -10, "depth": 0})
        sender.validate_payload({**self.payload, "temperature": 60, "depth": 10})

    def test_files_get_device_id_only_from_environment(self):
        values = {k: v for k, v in self.payload.items() if k != "deviceId"}
        with patch.object(sender.Path, "open", return_value=io.BytesIO(json.dumps(values).encode())):
            self.assertEqual(sender.build_payload("bound-id", False, "unused")["deviceId"], "bound-id")
        with patch.object(sender.Path, "open", return_value=io.BytesIO(json.dumps(self.payload).encode())):
            with self.assertRaises(sender.SenderError):
                sender.build_payload("bound-id", False, "unused")

    def test_https_url_rejects_secret_bearing_or_wrong_paths(self):
        for url in ("http://host/api", "https://user:password@host/api",
                    "https://host/api?token=hidden", "https://host/api#hidden",
                    "https://host/mobile", "https://host/api/pool/sensor-readings",
                    "https://host:bad/api", None):
            with self.subTest(url=url), self.assertRaises(sender.SenderError):
                sender.endpoint(url)
        self.assertEqual(sender.endpoint(self.base + "/"), self.base + "/pool/sensor-readings")

    def test_request_uses_correct_method_headers_payload_and_timeout(self):
        opener = Mock()
        opener.open.return_value = self.response()
        sender.post_reading(self.base, self.payload, self.secret, "synthetic-edge-token", timeout=7, opener=opener)
        request = opener.open.call_args.args[0]
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(request.full_url, self.base + "/pool/sensor-readings")
        headers = {k.lower(): v for k, v in request.header_items()}
        self.assertEqual(headers["x-sedad-device-token"], self.secret)
        self.assertEqual(headers["authorization"], "Bearer synthetic-edge-token")
        self.assertEqual(json.loads(request.data), self.payload)
        self.assertEqual(opener.open.call_args.kwargs["timeout"], 7)

    def test_auth_errors_and_redirects_are_terminal_and_do_not_leak(self):
        for status in (301, 302, 303, 307, 308, 401, 403, 503):
            opener = Mock()
            opener.open.side_effect = urllib.error.HTTPError(
                self.base, status, self.secret, {}, io.BytesIO(self.secret.encode()))
            sleep = Mock()
            with self.subTest(status=status), self.assertRaises(sender.SenderError) as raised:
                self.post(opener, sleep=sleep)
            self.assertNotIn(self.secret, str(raised.exception))
            self.assertEqual(opener.open.call_count, 1)
            sleep.assert_not_called()

    def test_redirect_handler_refuses_to_forward_request(self):
        self.assertIsNone(sender.NoRedirect().redirect_request(Mock(), Mock(), 307, "", {}, "https://elsewhere.invalid"))

    def test_pre_delivery_errors_and_429_have_bounded_backoff(self):
        for failure in (urllib.error.URLError(socket.gaierror()),
                        urllib.error.URLError(ConnectionRefusedError()),
                        urllib.error.HTTPError(self.base, 429, "", {}, None)):
            opener = Mock()
            opener.open.side_effect = failure
            sleep = Mock()
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(sender.SenderError) as raised:
                self.post(opener, attempts=4, sleep=sleep)
            self.assertEqual(raised.exception.code, 4)
            self.assertEqual(opener.open.call_count, 4)
            self.assertEqual([call.args[0] for call in sleep.call_args_list], [0.5, 1, 2])

    def test_transient_failure_can_recover_within_budget(self):
        opener = Mock()
        opener.open.side_effect = [urllib.error.URLError(ConnectionRefusedError()), self.response()]
        with contextlib.redirect_stderr(io.StringIO()):
            self.post(opener, sleep=Mock())
        self.assertEqual(opener.open.call_count, 2)

    def test_ambiguous_failures_are_not_retried(self):
        for error in (TimeoutError(self.secret), urllib.error.URLError(TimeoutError(self.secret)),
                      ConnectionResetError(self.secret),
                      urllib.error.HTTPError(self.base, 500, self.secret, {}, None)):
            opener = Mock()
            opener.open.side_effect = error
            with self.subTest(error=type(error)), self.assertRaises(sender.SenderError) as raised:
                self.post(opener, sleep=Mock())
            self.assertNotIn(self.secret, str(raised.exception))
            self.assertEqual(opener.open.call_count, 1)

    def test_html_wrong_status_and_invalid_confirmation_never_report_success(self):
        for response in (self.response(status=200, content_type="text/html", raw=b"login"),
                         self.response(content_type="text/html", raw=b"login"),
                         self.response(raw=b"not json"), self.response(raw=b"{}"),
                         self.response(raw=b"x" * (sender.MAX_RESPONSE + 1))):
            opener = Mock()
            opener.open.return_value = response
            with self.assertRaises(sender.SenderError):
                self.post(opener)
            self.assertEqual(opener.open.call_count, 1)

    def test_invalid_tokens_and_retry_limits_never_open_connection(self):
        opener = Mock()
        for kwargs in ({"attempts": 0}, {"attempts": 5}, {"timeout": 0},
                       {"timeout": float("nan")}, {"timeout": 31}):
            with self.assertRaises(sender.SenderError):
                self.post(opener, **kwargs)
        for value in ("", "short", "x" * 32 + "\n", "x" * 4097):
            with self.assertRaises(sender.SenderError):
                sender.post_reading(self.base, self.payload, value, opener=opener)
        opener.open.assert_not_called()


if __name__ == "__main__":
    unittest.main()
