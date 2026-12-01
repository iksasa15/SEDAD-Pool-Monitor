const transports = new WeakSet();
let sequence = 0;
function createMockTransport(handler) {
  if (typeof handler !== 'function') throw Error('ISOLATION_MOCK_REQUIRED');
  const transport = Object.freeze({ request: handler });
  transports.add(transport);
  return transport;
}
function createMobileTestClient(transport) {
  if (!transports.has(transport)) throw Error('ISOLATION_MOCK_REQUIRED');
  const id = ++sequence;
  return Object.freeze({
    key: Object.freeze(['isolated-mobile-probe', id]),
    async read() {
      const reply = await transport.request('/isolation/probes');
      if (!reply || reply.source !== 'SIMULATED' || !Array.isArray(reply.probes) ||
          reply.probes.some(item => !item || Object.keys(item).join(',') !== 'marker' ||
            item.marker !== 'synthetic-probe')) throw Error('ISOLATION_RESPONSE_REJECTED');
      return reply;
    },
  });
}
module.exports = { createMockTransport, createMobileTestClient };
