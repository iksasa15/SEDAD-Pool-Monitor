// Receipt time is client query metadata, not a sensor capture timestamp.
export function formatApiReceipt(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0)
    return 'API receipt time unavailable';
  return `Received ${new Date(timestamp).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit',
  })}`;
}
