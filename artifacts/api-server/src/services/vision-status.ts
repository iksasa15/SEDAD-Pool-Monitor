type VisionLevel = "SAFE" | "WARNING" | "DANGER" | "UNKNOWN";

type VisionReading = {
  level: VisionLevel;
  riskScore: number | null;
  health: string;
  receivedAt: number;
};

let latest: VisionReading | null = null;

export function saveVisionStatus(input: unknown) {
  if (!input || typeof input !== "object") return false;

  const data = input as Record<string, unknown>;
  const level = data.level as VisionLevel;

  if (!["SAFE", "WARNING", "DANGER", "UNKNOWN"].includes(level))
    return false;

  if (typeof data.health !== "string" || !data.health ||
      data.health.length > 100) return false;

  const score = data.riskScore;
  if (level !== "UNKNOWN" &&
      (typeof score !== "number" || !Number.isFinite(score) ||
       score < 0 || score > 100)) return false;

  if (level === "SAFE" && data.health !== "OK") return false;

  latest = {
    level,
    riskScore: level === "UNKNOWN" ? null : score as number,
    health: data.health,
    receivedAt: Date.now(),
  };

  return true;
}

export function getVisionStatus() {
  if (!latest || Date.now() - latest.receivedAt > 10000) {
    return {
      level: "UNKNOWN",
      riskScore: null,
      health: "NO_FRESH_DATA",
      receivedAt: latest?.receivedAt ?? null,
    };
  }

  return { ...latest };
}
