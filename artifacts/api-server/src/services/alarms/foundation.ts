/**
 * Deliberate non-configurable activation barrier for the foundation release.
 * No worker, database adapter, threshold, scheduler or motor bridge is started.
 * Removing this barrier requires the separately approved persistence/activation phase.
 */
export function disabledMonitoringStatus() {
  return {
    assessment: "Unknown" as const,
    scope: "configured-sensor-monitoring" as const,
    engineState: "disabled" as const,
    evaluatedAt: null,
    reasons: [
      "Automatic sensor alarms are disabled.",
      "Thresholds, diagnostics, timing and calibration require explicit approval.",
      "Durable storage and restart-safe processing have not been activated.",
    ],
    physicalSampleFreshnessVerified: false,
    manualTestAlertsAvailable: true,
  };
}
