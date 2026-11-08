export type GrantIdentity = {
  subject: string;
  issuer: string;
  environment: "development" | "production";
};

export function issuerFromKey(key: string | undefined): string | null {
  if (!key || !/^pk_(test|live)_[A-Za-z0-9_=+-]+$/.test(key)) return null;
  const host = Buffer.from(key.replace(/^pk_(test|live)_/, ""), "base64").toString("utf8");
  if (!/^[a-zA-Z0-9.-]+\$$/.test(host)) return null;
  return `https://${host.slice(0, -1).toLowerCase()}`;
}

/** Input must come from getAuth's VERIFIED session claims, never JWT decoding. */
export function verifiedGrantIdentity(
  subject: string | null | undefined,
  issuer: unknown,
  key: string | undefined,
  production: boolean,
): GrantIdentity | null {
  if (!subject || typeof issuer !== "string") return null;
  if (!key?.startsWith(production ? "pk_live_" : "pk_test_")) return null;
  const expected = issuerFromKey(key);
  if (!expected || issuer !== expected) return null;
  return { subject, issuer, environment: production ? "production" : "development" };
}
