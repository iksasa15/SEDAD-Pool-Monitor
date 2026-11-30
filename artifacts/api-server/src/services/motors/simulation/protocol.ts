import { exactObject, isAction, isCounter, isId, isTick, requireSafe, SimulationError, type Action } from "./model";

/** Simulation v1 control namespace, distinct from all existing sensor/BLE formats. */
export const MAX_FRAME_BYTES = 4096; // Payload bytes, excluding the terminating LF.
type Header<K extends string> = Readonly<{ type: "control"; v: 1; kind: K }>;
type Fence = Readonly<{ bootId: string; generation: string; sessionId: string }>;
export type HelloFrame = Header<"hello"> & Readonly<{ bootId: string; generation: string }>;
export type AcquireFrame = Header<"acquire"> & Fence;
export type GrantFrame = Header<"grant"> & Fence & Readonly<{
  grantId: string; challengeId: string; expiresAtTick: number;
  heartbeatUntilTick: number; sessionUntilTick: number;
}>;
export type HeartbeatFrame = Header<"heartbeat"> & Fence & Readonly<{
  sequence: string; challengeId: string;
}>;
export type CommandFrame = Header<"command"> & Fence & Readonly<{
  commandId: string; deliveryId: string; sequence: string; action: Action;
  expiresAtTick: number; grantId: string | null;
}>;
export type EventFrame = Header<"event"> & Fence & Readonly<{
  eventId: string; commandId: string; deliveryId: string; sequence: string;
  event: "ACCEPTED" | "EXECUTING" | "OUTPUTS_DISABLED" | "REJECTED";
}>;
export type ReleaseFrame = Header<"release"> & Fence;
export type Frame = HelloFrame | AcquireFrame | GrantFrame | HeartbeatFrame | CommandFrame | EventFrame | ReleaseFrame;
export type InputFrame = AcquireFrame | HeartbeatFrame | CommandFrame | ReleaseFrame;
const base = ["type", "v", "kind"];
const fence = ["bootId", "generation", "sessionId"];
const fields: Record<Frame["kind"], string[]> = {
  hello: ["bootId", "generation"],
  acquire: fence,
  grant: [...fence, "grantId", "challengeId", "expiresAtTick", "heartbeatUntilTick", "sessionUntilTick"],
  heartbeat: [...fence, "sequence", "challengeId"],
  command: [...fence, "commandId", "deliveryId", "sequence", "action", "expiresAtTick", "grantId"],
  event: [...fence, "eventId", "commandId", "deliveryId", "sequence", "event"],
  release: fence,
};
export function validateFrame(value: unknown): Frame {
  requireSafe(value !== null && typeof value === "object");
  const kind = Object.getOwnPropertyDescriptor(value, "kind")?.value;
  requireSafe(typeof kind === "string" && Object.hasOwn(fields, kind), "INVALID_FRAME");
  exactObject(value, [...base, ...fields[kind as Frame["kind"]]]);
  requireSafe(value.type === "control" && value.v === 1, "INVALID_PROTOCOL");
  requireSafe(isId(value.bootId) && isCounter(value.generation), "INVALID_FENCE");
  if (kind !== "hello") requireSafe(isId(value.sessionId), "INVALID_FENCE");
  for (const key of ["grantId", "challengeId", "commandId", "deliveryId", "eventId"]) {
    if (Object.hasOwn(value, key)) {
      if (key === "grantId" && kind === "command" && value.action === "STOP") {
        requireSafe(value[key] === null, "INVALID_STOP_GRANT");
      } else requireSafe(isId(value[key]), "INVALID_IDENTIFIER");
    }
  }
  if (Object.hasOwn(value, "sequence")) requireSafe(isCounter(value.sequence) && value.sequence !== "0", "INVALID_SEQUENCE");
  if (kind === "command") requireSafe(isAction(value.action), "INVALID_ACTION");
  for (const key of ["expiresAtTick", "heartbeatUntilTick", "sessionUntilTick"]) {
    if (Object.hasOwn(value, key)) requireSafe(isTick(value[key]), "INVALID_DEADLINE");
  }
  if (kind === "grant") requireSafe(
    (value.expiresAtTick as number) <= (value.heartbeatUntilTick as number) &&
    (value.heartbeatUntilTick as number) <= (value.sessionUntilTick as number), "INVALID_DEADLINE");
  if (kind === "event") requireSafe(
    ["ACCEPTED", "EXECUTING", "OUTPUTS_DISABLED", "REJECTED"].includes(value.event as string), "INVALID_EVENT");
  return Object.freeze({ ...value }) as Frame;
}

/** Flat JSON only: detect duplicate (including escaped) names BEFORE JSON.parse
 * could erase them. Nested objects/arrays are not part of this control protocol. */
function parseFlat(text: string): unknown {
  let i = 0;
  const whitespace = () => { while (/[ \t\r\n]/.test(text[i] ?? "") && i < text.length) i++; };
  function stringToken(): string {
    const start = i;
    requireSafe(text[i++] === '"', "MALFORMED_JSON");
    while (i < text.length) {
      const character = text[i++];
      if (character === "\\") { i++; continue; }
      if (character === '"') {
        try { return JSON.parse(text.slice(start, i)); } catch { throw new SimulationError("MALFORMED_JSON"); }
      }
    }
    throw new SimulationError("MALFORMED_JSON");
  }
  const result: Record<string, unknown> = Object.create(null);
  whitespace(); requireSafe(text[i++] === "{", "MALFORMED_JSON"); whitespace();
  if (text[i] !== "}") {
    while (true) {
      const key = stringToken();
      requireSafe(!Object.hasOwn(result, key), "DUPLICATE_FIELD");
      whitespace(); requireSafe(text[i++] === ":", "MALFORMED_JSON"); whitespace();
      let value: unknown;
      if (text[i] === '"') value = stringToken();
      else {
        const start = i;
        while (i < text.length && !/[,} \t\r\n]/.test(text[i])) i++;
        const token = text.slice(start, i);
        requireSafe(/^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)$/.test(token), "MALFORMED_JSON");
        try { value = JSON.parse(token); } catch { throw new SimulationError("MALFORMED_JSON"); }
        requireSafe(typeof value !== "number" || Number.isFinite(value), "NONFINITE_NUMBER");
      }
      result[key] = value;
      whitespace();
      if (text[i] === "}") break;
      requireSafe(text[i++] === ",", "MALFORMED_JSON"); whitespace();
    }
  }
  requireSafe(text[i++] === "}", "MALFORMED_JSON"); whitespace();
  requireSafe(i === text.length, "MALFORMED_JSON");
  return result;
}
export function decodeFrame(line: string): Frame {
  requireSafe(typeof line === "string" && !line.includes("\n"), "INVALID_LINE");
  requireSafe(new TextEncoder().encode(line).length <= MAX_FRAME_BYTES, "FRAME_TOO_LARGE");
  return validateFrame(parseFlat(line));
}
export function encodeFrame(value: unknown): Uint8Array {
  const frame = validateFrame(value), line = JSON.stringify(frame);
  requireSafe(new TextEncoder().encode(line).length <= MAX_FRAME_BYTES, "FRAME_TOO_LARGE");
  return new TextEncoder().encode(line + "\n");
}
/** Bounded partial-frame state. A timeout is simply no push; it never flushes.
 * Errors contain codes only. Callers must fence control on stream corruption. */
export class FrameDecoder {
  private bytes: number[] = [];
  private discarding = false;
  push(chunk: Uint8Array): { frames: Frame[]; errors: string[] } {
    requireSafe(chunk instanceof Uint8Array, "INVALID_BYTES");
    const frames: Frame[] = [], errors: string[] = [];
    for (const byte of chunk) {
      if (byte === 10) {
        if (!this.discarding) {
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(this.bytes));
            frames.push(decodeFrame(text));
          } catch (error) { errors.push(error instanceof SimulationError ? error.code : "INVALID_UTF8"); }
        }
        this.bytes = []; this.discarding = false;
      } else if (!this.discarding) {
        if (this.bytes.length === MAX_FRAME_BYTES) {
          this.bytes = []; this.discarding = true; errors.push("FRAME_TOO_LARGE");
        } else this.bytes.push(byte);
      }
    }
    return { frames, errors };
  }
  /** Reconnect/reboot must discard incomplete old bytes, never join sessions. */
  reset(): void { this.bytes = []; this.discarding = false; }
}
