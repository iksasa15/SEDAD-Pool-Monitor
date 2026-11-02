#!/usr/bin/env python3
"""SEDAD single-reading sender. Offline dry run by default; standard library only."""
import argparse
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


FIELDS = {"deviceId", "temperature", "salinity", "depth", "cameraStatus", "safetyNetStatus"}
MAX_RESPONSE = 65536


class SenderError(Exception):
    def __init__(self, message, code=2):
        super().__init__(message)
        self.code = code


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward either credential to a redirected host/login page.
        return None


def validate_payload(payload):
    if not isinstance(payload, dict) or set(payload) != FIELDS:
        raise SenderError("Payload must contain exactly the seven documented API fields.")
    if not isinstance(payload["deviceId"], str) or not payload["deviceId"].strip():
        raise SenderError("A nonempty deviceId is required.")
    for key, low, high in (("temperature", -10, 60), ("depth", 0, 10)):
        value = payload[key]
        if (isinstance(value, bool) or not isinstance(value, (int, float))
                or not math.isfinite(value) or not low <= value <= high):
            raise SenderError(f"{key} must be a finite number between {low} and {high}.")
    for key, choices in (
        ("salinity", ("Low", "Normal", "High")),
        ("cameraStatus", ("Online", "Offline")),
        ("safetyNetStatus", ("Lowered", "Raised")),
    ):
        if payload[key] not in choices:
            raise SenderError(f"{key} must use a documented, case-sensitive enum value.")
    return payload


def build_payload(device_id, simulate, payload_file):
    if not device_id or device_id != device_id.strip():
        raise SenderError("Set SEDAD_DEVICE_ID to the registered Raspberry Pi ID, without surrounding whitespace.")
    if simulate:
        values = dict(temperature=28, salinity="Low", depth=1.4,
                      cameraStatus="Offline", safetyNetStatus="Lowered")
    else:
        if not payload_file:
            raise SenderError("Choose --simulate for an offline example, or --payload-file for externally supplied readings.")
        try:
            # Bound file size; no file contents or exception details enter logs.
            with Path(payload_file).open("rb") as source:
                raw = source.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                raise SenderError("Payload file exceeds 64 KiB.")
            values = json.loads(raw)
        except (OSError, ValueError, UnicodeError):
            raise SenderError("Cannot read payload file as JSON; check its path, permissions and syntax.") from None
        if not isinstance(values, dict) or set(values) != FIELDS - {"deviceId"}:
            raise SenderError("Payload file must contain the six documented reading fields; deviceId comes only from the environment.")
    return validate_payload({"deviceId": device_id, **values})


def endpoint(api_url):
    try:
        parts = urllib.parse.urlsplit(api_url or "")
        valid = (parts.scheme == "https" and parts.hostname
                 and parts.path.rstrip("/") == "/api"
                 and not parts.username and not parts.password
                 and not parts.query and not parts.fragment
                 and not any(c.isspace() or ord(c) < 32 for c in api_url))
        # Accessing port checks invalid port syntax as well.
        parts.port
        if not valid:
            raise ValueError
    except (ValueError, TypeError):
        raise SenderError("SEDAD_API_URL must be an HTTPS API base ending in /api, without credentials, query or fragment.") from None
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, "/api/pool/sensor-readings", "", ""))


def token(value, name, minimum):
    if (not value or not minimum <= len(value) <= 4096
            or not value.isascii() or any(c.isspace() or ord(c) < 33 or ord(c) == 127 for c in value)):
        raise SenderError(f"{name} is missing or invalid; use an ASCII token without whitespace ({minimum}–4096 characters).")
    return value


def post_reading(url, payload, device_token, edge_token=None, *, timeout=10,
                 attempts=3, opener=None, sleep=time.sleep):
    """No network call occurs until this function is explicitly invoked."""
    validate_payload(payload)
    url = endpoint(url)
    device_token = token(device_token, "SEDAD_DEVICE_TOKEN", 32)
    if edge_token is not None:
        edge_token = token(edge_token, "SEDAD_REPLIT_ACCESS_TOKEN", 1)
    if not math.isfinite(timeout) or not 1 <= timeout <= 30 or not 1 <= attempts <= 4:
        raise SenderError("Timeout must be 1–30 seconds; attempts must be 1–4.")
    opener = opener or urllib.request.build_opener(NoRedirect())
    headers = {"Content-Type": "application/json", "Accept": "application/json",
               "X-SEDAD-Device-Token": device_token}
    if edge_token:
        headers["Authorization"] = "Bearer " + edge_token
    body = json.dumps(payload, allow_nan=False).encode("utf-8")
    for attempt in range(1, attempts + 1):
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with opener.open(request, timeout=timeout) as response:
                if response.status != 201:
                    raise SenderError("Expected HTTP 201; possible login page or wrong API. Outcome unconfirmed; not retried.", 6)
                if response.headers.get_content_type() != "application/json":
                    raise SenderError("HTTP 201 was not JSON. Save outcome unconfirmed; not retried.", 5)
                raw = response.read(MAX_RESPONSE + 1)
                if len(raw) > MAX_RESPONSE:
                    raise SenderError("Response exceeded 64 KiB. Save outcome unconfirmed; not retried.", 5)
                try:
                    saved = json.loads(raw)
                except (ValueError, UnicodeError):
                    raise SenderError("Response was not valid JSON. Save outcome unconfirmed; not retried.", 5) from None
                if (not isinstance(saved, dict) or not isinstance(saved.get("id"), str)
                        or not saved["id"] or not isinstance(saved.get("recordedAt"), str)
                        or not saved["recordedAt"]
                        or any(saved.get(key) != value for key, value in payload.items())):
                    raise SenderError("Response did not confirm this reading. Save outcome unconfirmed; not retried.", 5)
                return
        except urllib.error.HTTPError as error:
            status = error.code
            error.close()
            if status == 401:
                raise SenderError("HTTP 401: authentication rejected. Check the separate SEDAD device token and, for a private URL, the Replit environment-specific access token. Not retried.", 3) from None
            if status == 403:
                raise SenderError("HTTP 403: access denied. Check private-URL access, device ID binding, and that the device is registered as Raspberry Pi. Not retried.", 3) from None
            if 300 <= status < 400:
                raise SenderError("HTTP redirect blocked. A private Preview login gate or wrong URL may be responsible. No credentials were forwarded; not retried.", 6) from None
            if status == 503:
                raise SenderError("HTTP 503: backend/device ingestion unavailable; check server device-token configuration. Save outcome unconfirmed; not retried.", 5) from None
            if status != 429:
                raise SenderError(f"HTTP {status}: request failed. Check API configuration/validation or server health. Save outcome unconfirmed; not retried.", 5) from None
            # A rate-limit rejection may be retried, with a strict local bound.
            retry_reason = "HTTP 429 rate limit"
        except urllib.error.URLError as error:
            if not isinstance(error.reason, (socket.gaierror, ConnectionRefusedError)):
                raise SenderError("Network/TLS/timeout failure: the save outcome is unknown. Not retried because the API has no idempotency support.", 5) from None
            retry_reason = "DNS lookup or connection refusal before delivery"
        except (TimeoutError, OSError, http.client.HTTPException):
            raise SenderError("Connection/read failure: the save outcome is unknown. Check saved readings before manually retrying.", 5) from None
        if attempt == attempts:
            raise SenderError(f"{retry_reason}: bounded attempts exhausted. No automatic restart.", 4)
        delay = min(0.5 * 2 ** (attempt - 1), 4)
        print(f"{retry_reason}; retry {attempt + 1}/{attempts} in {delay:g}s.", file=sys.stderr)
        sleep(delay)


def main(argv=None, environ=None):
    env = os.environ if environ is None else environ
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--simulate", action="store_true", help="Generate a labeled example; dry run ONLY.")
    source.add_argument("--payload-file", help="JSON reading supplied by a future sensor adapter; contains no deviceId.")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Offline validation (also the default).")
    mode.add_argument("--send", action="store_true", help="Explicitly POST one externally supplied reading; changes server records.")
    parser.add_argument("--timeout", type=float, default=10, help="Per-socket timeout, seconds (1–30).")
    parser.add_argument("--attempts", type=int, default=3, help="Total attempts for safe transient failures (1–4).")
    args = parser.parse_args(argv)
    try:
        if args.simulate and args.send:
            raise SenderError("Simulated uploads are disabled: the current API cannot persist a simulation label. Use --simulate --dry-run.")
        payload = build_payload(env.get("SEDAD_DEVICE_ID"), args.simulate, args.payload_file)
        if not math.isfinite(args.timeout) or not 1 <= args.timeout <= 30 or not 1 <= args.attempts <= 4:
            raise SenderError("Timeout must be 1–30 seconds; attempts must be 1–4.")
        if env.get("SEDAD_API_URL"):
            endpoint(env["SEDAD_API_URL"])
        if not args.send:
            print("SIMULATED — OFFLINE DRY RUN" if args.simulate else "FILE INPUT — OFFLINE DRY RUN (sensor origin not independently verified)")
            print("Payload valid. No network requests or database changes. Tokens are not required or displayed.")
            print(json.dumps({**payload, "deviceId": "<from SEDAD_DEVICE_ID; not displayed>"}, indent=2))
            return 0
        print("SEND explicitly enabled: a successful POST saves a reading and updates device statuses.", file=sys.stderr)
        post_reading(env.get("SEDAD_API_URL"), payload, env.get("SEDAD_DEVICE_TOKEN"),
                     env.get("SEDAD_REPLIT_ACCESS_TOKEN") or None,
                     timeout=args.timeout, attempts=args.attempts)
        print("Reading accepted and confirmed (HTTP 201). Response contents are not logged.")
        return 0
    except SenderError as error:
        print(str(error), file=sys.stderr)
        return error.code
    except KeyboardInterrupt:
        print("Cancelled. If a send was in progress, its save outcome may be unknown.", file=sys.stderr)
        return 130
    except Exception:
        # Never emit exception repr/tracebacks containing a request or credential.
        print("Sender failed unexpectedly; details withheld to avoid exposing credentials. No automatic retry.", file=sys.stderr)
        return 5


if __name__ == "__main__":
    sys.exit(main())
