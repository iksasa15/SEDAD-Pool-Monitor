"""Receive-only decoder for the supplied SEDAD-MERGED-2.0 firmware.

No Bluetooth, HTTP, credentials, motor control or persistence dependencies.
Notification boundaries matter for the binary/text message discriminators.
"""

import json
import math
import struct
import time

SERVICE_UUID = "7f340001-8e21-4ad3-9b5c-70421b751901"
TX_UUID = "7f340002-8e21-4ad3-9b5c-70421b751901"
REQUIRED = {
    "v", "t", "tds", "d", "net", "pos", "pos_estimated", "ack", "error",
    "limits", "tds_comp", "tds_v", "temp_status", "distance_status",
    "tds_status", "fw", "calibration",
}


def _number(value, low, high):
    return value is None or (
        type(value) in (int, float) and math.isfinite(value) and low <= value <= high
    )


def _uint(value, high):
    return type(value) is int and 0 <= value <= high


def _text(value, limit=128):
    return isinstance(value, str) and len(value) <= limit and all(
        ord(c) >= 32 and ord(c) != 127 for c in value
    )


def validate_sensor(packet):
    """Validate this exact firmware contract, retaining all raw JSON fields.

    Bounds are firmware measurement/serialization bounds, NOT water-quality
    categories. Null is a valid unavailable measurement, never coerced to zero.
    """
    if not isinstance(packet, dict) or REQUIRED != packet.keys():
        raise ValueError("sensor packet has missing or unexpected fields")
    if type(packet["v"]) is not int or packet["v"] != 1:
        raise ValueError("unsupported protocol version")
    if packet["fw"] != "SEDAD-MERGED-2.0":
        raise ValueError("unsupported firmware")
    for key, low, high in (
        ("t", -20, 85), ("tds", 0, 1000), ("d", 3, 400),
        ("tds_v", 0, 3.3), ("pos", 0, 1),
    ):
        if not _number(packet[key], low, high):
            raise ValueError(f"invalid {key}")
    if packet["t"] == 85:  # firmware rejects DS18B20 power-on sentinel
        raise ValueError("invalid temperature sentinel")
    if packet["net"] not in ("mixed", "raising", "lowering", "up", "down", "stopped"):
        raise ValueError("invalid net state")
    if packet["pos_estimated"] is not True or packet["calibration"] is not True:
        raise ValueError("unexpected position/calibration flags")
    if type(packet["tds_comp"]) is not bool:
        raise ValueError("invalid tds_comp")
    if not _uint(packet["ack"], 2**32 - 1) or not _uint(packet["limits"], 15):
        raise ValueError("invalid acknowledgement or limit mask")
    for key in ("error", "temp_status", "distance_status", "tds_status"):
        if not _text(packet[key]):
            raise ValueError(f"invalid {key}")
    return packet


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def _reject_constant(_):
    raise ValueError("non-finite JSON number")


class NotificationDecoder:
    """Bounded incremental NDJSON parser; binary/text frames never enter JSON."""

    def __init__(self, max_line=1024, fragment_timeout=2.0, clock=time.monotonic):
        if not 680 <= max_line <= 8192 or not math.isfinite(fragment_timeout) or fragment_timeout <= 0:
            raise ValueError("invalid decoder bounds")
        self.max_line = max_line
        self.fragment_timeout = fragment_timeout
        self.clock = clock
        self.reset()

    def reset(self):
        self.buffer = bytearray()
        self.started_at = None
        self.last_sensor_at = None
        self.motor_times = {}

    def _clear_fragment(self):
        self.buffer.clear()
        self.started_at = None

    def expire(self):
        if self.started_at is not None and self.clock() - self.started_at >= self.fragment_timeout:
            self._clear_fragment()
            return [{"type": "protocol_error", "reason": "incomplete JSON timed out"}]
        return []

    def status(self, connected, connected_at, stale_after):
        now = self.clock()
        age = None if self.last_sensor_at is None else max(0, now - self.last_sensor_at)
        return {
            "type": "connection",
            "state": "disconnected" if not connected else (
                "stale" if (age is not None and age >= stale_after) or (
                    age is None and now - connected_at >= stale_after
                ) else "waiting" if age is None else "receiving"
            ),
            "sensor_packet_age_seconds": age,
            "motor_packet_age_seconds": {
                str(i): max(0, now - t) for i, t in self.motor_times.items()
            },
            "note": "Fresh packet receipt is not proof of healthy sensors or physical net position.",
        }

    def feed(self, notification):
        events = self.expire()
        data = bytes(notification)
        if not data:
            return events
        # BLE ATT value cannot exceed 512 bytes. Firmware uses 20-byte JSON chunks.
        if len(data) > 512:
            self._clear_fragment()
            return events + [{"type": "protocol_error", "reason": "oversized notification"}]
        if data[0] == 1:
            try:
                events.append(self._motor(data))
            except ValueError as exc:
                events.append({"type": "protocol_error", "reason": str(exc)})
            return events
        if data[0] == 2:
            try:
                text = data[1:].decode("utf-8", errors="strict")
                if not 1 <= len(data) <= 20 or not _text(text, 19):
                    raise ValueError("invalid text frame")
                events.append({"type": "device_text", "text": text})
            except (ValueError, UnicodeError):
                events.append({"type": "protocol_error", "reason": "invalid text frame"})
            return events
        for byte in data:
            # Firmware flat JSON has no nested objects or literal '{' in strings.
            # A new object start permits recovery after a missing newline/truncation.
            if byte == ord("{"):
                if self.buffer:
                    events.append({"type": "protocol_error", "reason": "JSON resynchronized"})
                self.buffer = bytearray(b"{")
                self.started_at = self.clock()
            elif byte == 10:
                if self.buffer:
                    events.append(self._sensor(bytes(self.buffer)))
                self._clear_fragment()
            elif self.buffer:
                if len(self.buffer) >= self.max_line:
                    events.append({"type": "protocol_error", "reason": "JSON buffer limit exceeded"})
                    self._clear_fragment()
                else:
                    self.buffer.append(byte)
            elif byte not in (13, 32, 9):
                # Do not retain arbitrary noise or emit one event per junk byte.
                if not events or events[-1].get("reason") != "unframed bytes discarded":
                    events.append({"type": "protocol_error", "reason": "unframed bytes discarded"})
        return events

    def _sensor(self, line):
        try:
            packet = json.loads(
                line.decode("utf-8"), object_pairs_hook=_unique_object,
                parse_constant=_reject_constant,
            )
            validate_sensor(packet)
        except (ValueError, UnicodeError, RecursionError, OverflowError, TypeError):
            return {"type": "protocol_error", "reason": "invalid sensor JSON/schema"}
        self.last_sensor_at = self.clock()
        return {
            "type": "sensor",
            "raw": packet,
            "units": {"t": "celsius", "tds": "ppm", "d": "cm", "tds_v": "volts", "pos": "fraction"},
            "position_interpretation": "estimated only; not confirmed physical position",
            "unavailable_fields": [k for k in ("t", "tds", "d", "tds_v", "pos") if packet[k] is None],
        }

    def _motor(self, data):
        if len(data) != 12:
            raise ValueError("motor frame must be 12 bytes")
        _, motor, known, limit, direction, mode, speed, inverted, pos, travel = struct.unpack("<8BHH", data)
        if (motor not in range(1, 5) or known not in (0, 1) or limit not in (0, 1)
                or direction not in (0, 1, 2) or mode not in range(5)
                or not 20 <= speed <= 100 or inverted not in (0, 1) or pos > 1000):
            raise ValueError("invalid motor frame fields")
        self.motor_times[motor] = self.clock()
        return {
            "type": "motor_status", "motor": motor,
            "firmware_position_known": bool(known),
            "upper_limit_reported": bool(limit), "direction_code": direction,
            "mode_code": mode, "speed_pct": speed, "inverted": bool(inverted),
            "raw_position_tenths_pct": pos, "estimated_position_pct": pos / 10 if known else None,
            "full_travel_ms": travel, "position_estimated": True,
            "physical_position_confirmed": False,
        }
