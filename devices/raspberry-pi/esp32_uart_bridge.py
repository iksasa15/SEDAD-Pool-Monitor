#!/usr/bin/env python3
"""Opt-in receive-only UART bridge. Offline validation unless --send is given.

Importing this module never opens serial, reads credentials or makes requests.
No BLE writes, UART writes, motor control, firmware changes or serial resets.
"""

import argparse
import os
import queue
import sys
import threading

import esp32_telemetry_sender as sender


READ_SIZE = 1024
SERIAL_TIMEOUT = 1


class LineBuffer:
    """Keep partial bytes across timeouts; discard oversized lines to newline."""

    def __init__(self, limit=sender.MAX_RESPONSE):
        self.limit = limit
        self.pending = bytearray()
        self.discarding = False

    def feed(self, chunk):
        for byte in chunk:
            if byte == 10:
                if not self.discarding:
                    yield bytes(self.pending).removesuffix(b"\r")
                self.pending.clear()
                self.discarding = False
            elif not self.discarding:
                if len(self.pending) >= self.limit:
                    self.pending.clear()
                    self.discarding = True
                    yield None  # Exactly one sanitized overflow report per line.
                else:
                    self.pending.append(byte)


def configuration(environ, send):
    identity = environ.get("SEDAD_DEVICE_ID")
    if (not isinstance(identity, str) or not identity or identity != identity.strip()
            or any(ord(char) < 32 or ord(char) == 127 for char in identity)):
        raise sender.SenderError("Set a valid SEDAD_DEVICE_ID before starting.")
    result = {"SEDAD_DEVICE_ID": identity}
    if send:
        # Read only the required entries; never copy or print the environment.
        result["SEDAD_API_URL"] = environ.get("SEDAD_API_URL")
        result["SEDAD_DEVICE_TOKEN"] = environ.get("SEDAD_DEVICE_TOKEN")
        sender.endpoint(result["SEDAD_API_URL"])
        # Validate credentials using the sender's own boundary, without HTTP.
        sender._token(result["SEDAD_DEVICE_TOKEN"])
    return result


def _start_worker(target):
    thread = threading.Thread(target=target, name="sedad-one-upload", daemon=True)
    thread.start()


def run_bridge(serial_port, *, environ=None, send=False, stopped=lambda: False,
               emit=print, start_worker=None):
    """Read until stopped/disconnected. HTTP runs off the UART-reading thread.

    Dependency injection is for offline tests. There is no automatic reconnect,
    repeat sending, retry loop or persistence. Return counters, not sensor data.
    """
    env = configuration(os.environ if environ is None else environ, send)
    worker = _start_worker if start_worker is None else start_worker
    lines = LineBuffer()
    results = queue.Queue(maxsize=1)
    stats = {"valid": 0, "invalid": 0, "ignored": 0,
             "upload_attempted": False, "upload_confirmed": False}
    pending_upload = False

    def drain():
        nonlocal pending_upload
        try:
            outcome = results.get_nowait()
        except queue.Empty:
            return
        pending_upload = False
        if outcome == "confirmed":
            stats["upload_confirmed"] = True
            emit("API confirmed one telemetry record. No more uploads this run.")
        elif outcome == "access":
            emit("Upload rejected: authentication/access failure. Not retried.")
        else:
            emit("Upload not confirmed. Save outcome may be unknown. Not retried.")

    def upload(packet):
        # Only fixed messages leave the worker. Never log exception text, JSON,
        # device identity, credentials, response bodies or remote URLs.
        try:
            sender.send_packet(packet, environ=env, attempts=1, timeout=10)
            outcome = "confirmed"
        except sender.SenderError as error:
            outcome = "access" if error.code == 3 else "unconfirmed"
        except Exception:
            outcome = "unconfirmed"
        results.put_nowait(outcome)

    emit("UART bridge: one upload attempt enabled." if send
         else "UART bridge: DRY RUN. Validating only; no HTTP transmission.")
    try:
        while not stopped():
            drain()
            chunk = serial_port.read(READ_SIZE)
            if not isinstance(chunk, bytes):
                raise OSError("Invalid serial result")
            # Empty reads mean timeout, not end-of-line: keep pending bytes.
            for line in lines.feed(chunk):
                if line is None:
                    stats["invalid"] += 1
                    emit("Oversized UART line discarded; waiting for next newline.")
                    continue
                if not line.strip():
                    continue
                try:
                    packet = sender.parse_packet(line.decode("utf-8"))
                    if not isinstance(packet, dict):
                        raise sender.SenderError("Expected object")
                    if packet.get("type") != "sensor":
                        stats["ignored"] += 1
                        continue
                    sender.map_uart_packet(packet, env["SEDAD_DEVICE_ID"])
                except (sender.SenderError, UnicodeError):
                    stats["invalid"] += 1
                    emit("Invalid sensor/JSON packet skipped; UART monitoring continues.")
                    continue
                stats["valid"] += 1
                emit("Valid sensor packet received." if send
                     else "Valid sensor packet: DRY RUN; no upload.")
                if send and not stats["upload_attempted"]:
                    # Latch BEFORE scheduling: failures cannot trigger repeats.
                    stats["upload_attempted"] = True
                    pending_upload = True
                    try:
                        worker(lambda packet=dict(packet): upload(packet))
                    except Exception:
                        pending_upload = False
                        emit("Upload worker unavailable. No automatic retry this run.")
            drain()
    except KeyboardInterrupt:
        emit("UART monitoring stopped.")
    except OSError:
        emit("UART disconnected/read failed. Monitoring stopped; no automatic restart.")
    finally:
        drain()
        if lines.pending or lines.discarding:
            emit("Incomplete UART line discarded at shutdown; it was not uploaded.")
        if pending_upload:
            emit("Upload may still be in progress; save outcome unconfirmed. Do not automatically restart.")
    return stats


def main(argv=None, environ=None, *, serial_factory=None, stopped=lambda: False,
         start_worker=None):
    parser = argparse.ArgumentParser(description="SEDAD UART bridge; dry-run by default, no UART writes.")
    parser.add_argument("--port", default="/dev/serial0")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--send", action="store_true", help="Enable at most ONE upload attempt per run.")
    mode.add_argument("--dry-run", action="store_true", help="Validate only; default.")
    args = parser.parse_args(argv)
    try:
        env = configuration(os.environ if environ is None else environ, args.send)
        if serial_factory is None:
            try:
                import serial
            except ImportError:
                print("pyserial is required on the Pi. See UART_BRIDGE.md.", file=sys.stderr)
                return 2
            serial_factory = serial.Serial
        with serial_factory(port=args.port, baudrate=115200, bytesize=8,
                            parity="N", stopbits=1, timeout=SERIAL_TIMEOUT) as port:
            run_bridge(port, environ=env, send=args.send, stopped=stopped,
                       start_worker=start_worker)
        return 0
    except KeyboardInterrupt:
        print("UART bridge stopped.", file=sys.stderr)
        return 0
    except sender.SenderError:
        print("Bridge configuration invalid. Check the required environment variables.", file=sys.stderr)
        return 2
    except Exception:
        print("UART bridge could not continue. Details withheld; check serial configuration.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
