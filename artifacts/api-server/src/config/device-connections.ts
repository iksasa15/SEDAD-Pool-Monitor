import type { DeviceConnections } from "@workspace/api-zod";

type Environment = Record<string, string | undefined>;

const endpoints = [
  { id: "camera", label: "Camera stream URL", key: "SEDAD_CAMERA_STREAM_URL",
    protocols: ["http:", "https:", "rtsp:", "rtsps:"] },
  { id: "raspberry-pi", label: "Raspberry Pi API URL", key: "SEDAD_RASPBERRY_PI_API_URL",
    protocols: ["http:", "https:"] },
  { id: "sensors", label: "Sensor API URL", key: "SEDAD_SENSOR_API_URL",
    protocols: ["http:", "https:"] },
] as const;

// Server-only configuration boundary. Never return a URL, parser exception,
// host, username, password, query token, or environment object to callers.
// Deliberately performs no fetch, DNS lookup, stream opening, or device action.
export function describeDeviceConnections(env: Environment): DeviceConnections {
  return {
    hardwareEnabled: false,
    mockFallbackEnabled: true,
    connections: endpoints.map((endpoint) => {
      const value = env[endpoint.key]?.trim();
      const base = { id: endpoint.id, label: endpoint.label };
      if (!value) return {
        ...base, configured: false, status: "not-configured" as const,
        message: `${endpoint.label} is not configured. Mock fallback remains enabled.`,
      };
      try {
        const url = new URL(value);
        if (!url.hostname || !(endpoint.protocols as readonly string[]).includes(url.protocol)) {
          throw new Error("Unsupported endpoint.");
        }
        return {
          ...base, configured: true, status: "not-connected" as const,
          message: "Configured, but hardware is disconnected. No connection has been attempted. Mock fallback remains enabled.",
        };
      } catch {
        return {
          ...base, configured: false, status: "invalid" as const,
          message: `Invalid ${endpoint.label.toLowerCase()}. Use ${endpoint.id === "camera" ? "HTTP, HTTPS, RTSP, or RTSPS" : "HTTP or HTTPS"}. Mock fallback remains enabled.`,
        };
      }
    }),
  };
}
