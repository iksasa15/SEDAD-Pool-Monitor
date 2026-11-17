#!/usr/bin/env python3
"""Raw ESP32 telemetry sender. No UART, hardware or network activity on import.

Standard library only. The CLI validates a UART packet file offline by default.
Only --send performs HTTP. Credentials are read at call time, never logged.
"""

import argparse
from datetime import datetime
import http.client
import json
import math
import os
from pathlib import Path
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request


NUMBER_FIELDS = ("temperature", "tds", "voltage")
NULLABLE_FIELDS = ("distance", "water_depth")
STATUS_FIELDS = (
    "ai_status", "net_status", "temperature_status", "tds_status", "distance_status",
)
REQUIRED_FIELDS = frozenset(("deviceId", *NUMBER_FIELDS, *NULLABLE_FIELDS, *STATUS_FIELDS))
MAX_RESPONSE = 65_536


class SenderError(Exception):
    """Sanitized error safe to display; never includes remote text or values."""

    def __init__(self, message, code=2):
        super().__init__(message)
        self.code = code


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _finite(value):
    try:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    except OverflowError:
        return False


def _text(value):
    return (isinstance(value, str) and bool(value) and value == value.strip()
            and not any(ord(char) < 32 or ord(char) == 127 for char in value))


def validate_payload(payload):
    """Require all eleven fields. Preserve numbers, nulls and raw status strings."""
    if not isinstance(payload, dict) or set(payload) != REQUIRED_FIELDS:
        raise SenderError("Missing or unexpected telemetry fields.")
    if not _text(payload["deviceId"]):
        raise SenderError("Invalid configured device identity.")
    for field in (*NUMBER_FIELDS, *NULLABLE_FIELDS):
        value = payload[field]
        if value is None and field in NULLABLE_FIELDS:
            continue
        if not _finite(value):
            raise SenderError("A required telemetry number is invalid.")
    if not all(_text(payload[field]) for field in STATUS_FIELDS):
        raise SenderError("A required telemetry status is invalid.")
    return payload


def map_uart_packet(packet, configured_device_id):
    """Map an already parsed sensor packet; identity comes from configuration.

    No unit conversion, guessed status, salinity/depth inference or UART I/O.
    Extra firmware diagnostics may exist but are not part of this API contract.
    """
    if not isinstance(packet, dict) or packet.get("type") != "sensor":
        raise SenderError("A sensor object is required.")
    if "deviceId" in packet and packet["deviceId"] != configured_device_id:
        raise SenderError("Packet identity conflicts with configured identity.")
    try:
        values = {field: packet[field] for field in REQUIRED_FIELDS - {"deviceId"}}
    except KeyError:
        raise SenderError("Required UART field is missing.") from None
    return validate_payload({"deviceId": configured_device_id, **values})


def endpoint(api_url):
    """Accept only a credential-free HTTPS API base ending in /api."""
    try:
        if not isinstance(api_url, str) or not api_url or any(
            char.isspace() or ord(char) < 32 or ord(char) == 127 for char in api_url
        ):
            raise ValueError
        parts = urllib.parse.urlsplit(api_url)
        if (parts.scheme != "https" or not parts.hostname or parts.username is not None
                or parts.password is not None or parts.query or parts.fragment
                or parts.path.rstrip("/") != "/api"):
            raise ValueError
        parts.port  # Validate malformed ports without printing their input.
    except (ValueError, TypeError):
        raise SenderError("SEDAD_API_URL must be an HTTPS base ending in /api, without credentials, query or fragment.") from None
    return urllib.parse.urlunsplit((
        parts.scheme, parts.netloc, "/api/pool/esp32-telemetry", "", "",
    ))


def _token(value):
    if (not _text(value) or not value.isascii() or not 32 <= len(value) <= 4096
            or any(char.isspace() for char in value)):
        raise SenderError("SEDAD_DEVICE_TOKEN is missing or invalid.")
    return value


def _object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def _nonfinite(_value):
    raise ValueError("Nonfinite JSON number")


def parse_packet(raw):
    """Strict bounded JSON parsing; does not read a serial port."""
    if not isinstance(raw, (str, bytes)) or len(raw) > MAX_RESPONSE:
        raise SenderError("Packet must be JSON within the 64 KiB limit.")
    try:
        if isinstance(raw, str) and len(raw.encode("utf-8")) > MAX_RESPONSE:
            raise ValueError
        return json.loads(raw, object_pairs_hook=_object, parse_constant=_nonfinite)
    except (ValueError, UnicodeError, RecursionError):
        raise SenderError("Packet is not valid, unambiguous finite JSON.") from None


def _confirmation(raw, payload):
    try:
        saved = parse_packet(raw)
        if not isinstance(saved, dict) or not REQUIRED_FIELDS.issubset(saved):
            raise ValueError
        validate_payload({field: saved[field] for field in REQUIRED_FIELDS})
        if not _text(saved.get("id")) or not isinstance(saved.get("recordedAt"), str):
            raise ValueError
        timestamp = datetime.fromisoformat(saved["recordedAt"].replace("Z", "+00:00"))
        if timestamp.tzinfo is None or timestamp.utcoffset() is None:
            raise ValueError
        if any(saved[field] != value for field, value in payload.items()):
            raise ValueError
        return saved
    except (SenderError, ValueError, TypeError, OverflowError):
        raise SenderError("Response did not confirm this reading. Save outcome unknown; not retried.", 5) from None


def post_reading(api_url, payload, device_token, *, timeout=10, attempts=1,
                 opener=None, sleep=time.sleep):
    """POST explicitly; return the confirmed saved record, never print it.

    Timeout is per blocking socket operation (1–30 seconds), not a guaranteed
    wall-clock deadline for DNS or a slow-drip response. At most four attempts.
    Only DNS/refused-connection failures and HTTP 429 are eligible for retries.
    """
    payload = dict(validate_payload(payload))
    url = endpoint(api_url)
    credential = _token(device_token)
    if not _finite(timeout) or not 1 <= timeout <= 30 or type(attempts) is not int or not 1 <= attempts <= 4:
        raise SenderError("Timeout must be 1–30 seconds and attempts an integer from 1–4.")
    try:
        body = json.dumps(payload, allow_nan=False).encode("utf-8")
    except (ValueError, UnicodeError):
        raise SenderError("Payload cannot be encoded safely.") from None
    if len(body) > MAX_RESPONSE:
        raise SenderError("Payload exceeds 64 KiB.")
    # Disable ambient proxy discovery. TLS certificate verification stays on.
    # A supplied opener is a trusted dependency-injection seam for offline tests.
    if opener is None:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    headers = {
        "Content-Type": "application/json", "Accept": "application/json",
        "X-SEDAD-Device-Token": credential,
    }
    for attempt in range(1, attempts + 1):
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with opener.open(request, timeout=timeout) as response:
                if response.status != 201 or response.headers.get_content_type() != "application/json":
                    raise SenderError("Expected JSON HTTP 201. Save outcome unknown; not retried.", 5)
                raw = response.read(MAX_RESPONSE + 1)
                if len(raw) > MAX_RESPONSE:
                    raise SenderError("Response exceeds 64 KiB. Save outcome unknown; not retried.", 5)
                return _confirmation(raw, payload)
        except urllib.error.HTTPError as error:
            status = error.code
            error.close()
            if status in (401, 403):
                raise SenderError(f"HTTP {status}: device access rejected; verify secure configuration and registration. Not retried.", 3) from None
            if 300 <= status < 400:
                raise SenderError("HTTP redirect blocked. Verify API URL and platform access. Not retried.", 6) from None
            if status != 429:
                raise SenderError(f"HTTP {status}: request failed. Save outcome unknown; not retried.", 5) from None
        except urllib.error.URLError as error:
            if not isinstance(error.reason, (socket.gaierror, ConnectionRefusedError)):
                raise SenderError("Network/TLS/timeout failure. Save outcome unknown; not retried.", 5) from None
        except (OSError, http.client.HTTPException):
            raise SenderError("Connection/read failure. Save outcome unknown; not retried.", 5) from None
        except SenderError:
            raise
        except Exception:
            raise SenderError("Transport failure. Save outcome unknown; not retried.", 5) from None
        if attempt == attempts:
            raise SenderError("Pre-delivery/rate-limit retry budget exhausted; no automatic restart.", 4)
        sleep(min(0.5 * 2 ** (attempt - 1), 4))


def send_packet(packet, *, environ=None, timeout=10, attempts=1, opener=None, sleep=time.sleep):
    """Explicit opt-in API for a future UART caller; reads credentials at call time."""
    env = os.environ if environ is None else environ
    payload = map_uart_packet(packet, env.get("SEDAD_DEVICE_ID"))
    return post_reading(
        env.get("SEDAD_API_URL"), payload, env.get("SEDAD_DEVICE_TOKEN"),
        timeout=timeout, attempts=attempts, opener=opener, sleep=sleep,
    )


def main(argv=None, environ=None, *, opener=None):
    parser = argparse.ArgumentParser(description="SEDAD raw ESP32 telemetry sender; offline validation by default.")
    parser.add_argument("--packet-file", required=True, help="UTF-8 UART sensor JSON; no credentials.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--send", action="store_true", help="Explicitly POST one packet; saves a server record.")
    mode.add_argument("--dry-run", action="store_true", help="Validate only (default); no token or API URL needed.")
    parser.add_argument("--timeout", type=float, default=10)
    parser.add_argument("--attempts", type=int, default=1, help="Default 1; optional 1–4 for safe retry cases only.")
    args = parser.parse_args(argv)
    env = os.environ if environ is None else environ
    try:
        if not _finite(args.timeout) or not 1 <= args.timeout <= 30 or not 1 <= args.attempts <= 4:
            raise SenderError("Timeout must be 1–30 seconds and attempts 1–4.")
        try:
            with Path(args.packet_file).open("rb") as source:
                packet = parse_packet(source.read(MAX_RESPONSE + 1))
        except OSError:
            raise SenderError("Packet file could not be read.") from None
        map_uart_packet(packet, env.get("SEDAD_DEVICE_ID"))
        if not args.send:
            print("Packet valid. OFFLINE validation only; no HTTP request made. Identity and credentials withheld.")
            return 0
        send_packet(packet, environ=env, timeout=args.timeout, attempts=args.attempts, opener=opener)
        print("API confirmed one saved telemetry record. Identity and credentials withheld.")
        return 0
    except SenderError as error:
        print(str(error), file=sys.stderr)
        return error.code
    except KeyboardInterrupt:
        print("Cancelled. If a send was in progress, its save outcome may be unknown.", file=sys.stderr)
        return 5
    except Exception:
        print("Sender failed; details withheld. Any in-progress save outcome is unknown.", file=sys.stderr)
        return 5


if __name__ == "__main__":
    sys.exit(main())
