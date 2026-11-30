import type { AppPrincipal } from "../../../middleware/user-authorization";
import type { GrantIdentity } from "../../grant-identity";
import { SafetyNetApiService } from "./service";

export interface MotorRuntime {
  readonly service: SafetyNetApiService;
  findPrincipal(identity: GrantIdentity): Promise<AppPrincipal | null>;
  close(): Promise<void>;
}
const disabled = new SafetyNetApiService();
let active: MotorRuntime | null = null;
let configured = false;
export function motorRuntime(): MotorRuntime | null { return active; }
export function motorRuntimeWasConfigured(): boolean { return configured; }
export function motorRuntimeService(): SafetyNetApiService { return active?.service ?? disabled; }
/** Trusted bootstrap only, before listening. Never an HTTP activation endpoint. */
export function installMotorRuntime(runtime: MotorRuntime): void {
  if (active) throw new Error("MOTOR_RUNTIME_ALREADY_INSTALLED");
  configured = true;
  active = runtime;
}
export async function closeMotorRuntime(): Promise<void> {
  const previous = active;
  active = null; // Deny new requests BEFORE releasing the executor lease.
  await previous?.close();
}
