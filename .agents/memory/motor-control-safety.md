---
name: Motor ownership safety
description: Approved BLE priority, UART fencing, STOP scope and simulation-only integration boundary.
---

BLE has priority over UART. A BLE connection immediately preempts UART ownership,
stops UART-controlled movement, and invalidates pending UART movement and grants.
BLE disconnect must not restore UART control: fresh acquisition and a new user
command are required.

UART STOP cannot override BLE ownership; reject it with `BLE_OWNS_CONTROL`.
Preserve BLE's existing STOP and local safety mechanisms without a silent UART
exception. While UART owns control, STOP has priority, invalidates pending
movement, and must not automatically resume movement.

No movement is permitted with uncertain ownership, session validity or
communication. No automatic movement replay after session loss, reboot,
reconnect or uncertain delivery. Estimated position is never physical
confirmation; outputs disabled does not prove a physically stationary mechanism.

The approved first motor PostgreSQL increment is disposable, simulation-only and
single-executor. USER actor IDs mean verified internal `users.id`, never Clerk
subjects. Startup/reconnection must fence recovered eligibility; durable receipts
do not authorize resuming a command. Operational storage and motor permissions
remain unapproved.

**Why:** The user explicitly approved these project safety decisions.

**How to apply:** Keep these semantics in future protocol, backend, Pi, firmware
and mobile designs. Simulation-only authorization does not authorize any real
transport, hardware action, firmware flashing, operational storage or activation.
