#!/usr/bin/env python3
"""Opt-in BLE notification listener. Never imports or calls the HTTP sender."""

import argparse
import asyncio
import json
import math
import sys
import time

from ble_protocol import NotificationDecoder, SERVICE_UUID, TX_UUID


def emit(event):
    print(json.dumps(event, ensure_ascii=True, allow_nan=False), flush=True)


async def discover(scanner, address, timeout):
    discovered = await asyncio.wait_for(
        scanner.discover(timeout=timeout, return_adv=True, service_uuids=[SERVICE_UUID]),
        timeout=timeout + 3,
    )
    candidates = [
        device for device, advertisement in discovered.values()
        if SERVICE_UUID in [u.lower() for u in (advertisement.service_uuids or [])]
        and (not address or device.address.lower() == address.lower())
    ]
    if len(candidates) != 1:
        raise RuntimeError(
            "No matching SEDAD service found; check power, Bluetooth and other connected clients."
            if not candidates else "Multiple SEDAD devices found; choose one with --address."
        )
    return candidates[0]


async def receive_session(device, client_factory, args, output=emit, clock=time.monotonic):
    decoder = NotificationDecoder(clock=clock)
    disconnected = asyncio.Event()
    loop = asyncio.get_running_loop()
    subscribed = False
    last_state = None
    connected_at = clock()

    def lost(_client):
        loop.call_soon_threadsafe(disconnected.set)

    def notification(_characteristic, data):
        if not disconnected.is_set():
            for event in decoder.feed(data):
                output(event)

    client = client_factory(device, disconnected_callback=lost, timeout=args.connect_timeout)
    try:
        await asyncio.wait_for(client.connect(), timeout=args.connect_timeout)
        if not client.is_connected or disconnected.is_set():
            raise RuntimeError("BLE disconnected during connection")
        # Verify GATT, not just an advertised name/UUID.
        service = client.services.get_service(SERVICE_UUID)
        characteristic = service.get_characteristic(TX_UUID) if service else None
        if characteristic is None or "notify" not in characteristic.properties:
            raise RuntimeError("SEDAD service/TX notification characteristic missing")
        connected_at = clock()
        await asyncio.wait_for(client.start_notify(characteristic, notification), timeout=args.connect_timeout)
        subscribed = True
        while client.is_connected and not disconnected.is_set():
            for event in decoder.expire():
                output(event)
            status = decoder.status(True, connected_at, args.stale_after)
            if status["state"] != last_state:
                output(status)
                last_state = status["state"]
            try:
                await asyncio.wait_for(disconnected.wait(), timeout=0.25)
            except asyncio.TimeoutError:
                pass
    finally:
        disconnected.set()
        # Drop partial packets and all freshness state on every disconnect.
        status = decoder.status(False, connected_at, args.stale_after)
        decoder.reset()
        output(status)
        if client.is_connected:
            try:
                if subscribed:
                    await asyncio.wait_for(client.stop_notify(TX_UUID), timeout=3)
            except Exception:
                output({"type": "connection_error", "reason": "notification cleanup failed"})
            finally:
                try:
                    await asyncio.wait_for(client.disconnect(), timeout=3)
                except Exception:
                    output({"type": "connection_error", "reason": "BLE disconnect cleanup failed"})


async def listen(args):
    # Offline tests/help need no external packages and cannot start scanning.
    try:
        from bleak import BleakClient, BleakScanner
    except ImportError:
        raise RuntimeError("Bleak is not installed; follow BLE_README.md setup.") from None
    for attempt in range(1, args.attempts + 1):
        try:
            device = await discover(BleakScanner, args.address, args.scan_timeout)
            await receive_session(device, BleakClient, args)
        except Exception as exc:
            output_reason = str(exc) or type(exc).__name__
            emit({"type": "connection_error", "reason": output_reason[:300], "attempt": attempt})
        if attempt < args.attempts:
            delay = min(2 ** (attempt - 1), 8)
            emit({"type": "reconnecting", "delay_seconds": delay})
            await asyncio.sleep(delay)
    emit({"type": "disconnected", "reason": "Attempt limit reached; restart manually."})
    return 1


def positive_seconds(value):
    seconds = float(value)
    if not math.isfinite(seconds) or not 0.1 <= seconds <= 300:
        raise argparse.ArgumentTypeError("must be finite, between 0.1 and 300 seconds")
    return seconds


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--listen", action="store_true", help="explicitly allow real BLE scan/connect/subscribe")
    parser.add_argument("--address", help="optional Bluetooth address when multiple matching devices exist")
    parser.add_argument("--scan-timeout", type=positive_seconds, default=8)
    parser.add_argument("--connect-timeout", type=positive_seconds, default=15)
    parser.add_argument("--stale-after", type=positive_seconds, default=3)
    parser.add_argument("--attempts", type=int, choices=range(1, 6), default=3)
    args = parser.parse_args(argv)
    if not args.listen:
        parser.error("No Bluetooth activity performed. Explicit --listen is required.")
    try:
        return asyncio.run(listen(args))
    except KeyboardInterrupt:
        return 130
    except RuntimeError as exc:
        emit({"type": "connection_error", "reason": str(exc)})
        return 1


if __name__ == "__main__":
    sys.exit(main())
