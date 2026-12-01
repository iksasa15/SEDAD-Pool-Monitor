// Jest itself sets this to 1 in --runInBand mode. No worker may inherit secrets.
if (process.env.JEST_WORKER_ID !== '1') throw Error('ISOLATION_WORKER_REJECTED');
delete process.env.JEST_WORKER_ID;
const { assertEnvironment, installGuard } = require('../guard.cjs');
assertEnvironment();
installGuard(); // No HTTP ports and no PostgreSQL socket permitted for mobile.
afterEach(() => {
  require('@testing-library/react-native').cleanup();
});
