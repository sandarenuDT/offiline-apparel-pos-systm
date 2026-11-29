// Runs BEFORE any test file imports app code, so env.ts reads these values.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/darimac_test';
process.env.ADMIN_API_KEY = 'test-admin-key-1234567890';
process.env.RATE_LIMIT_PER_MIN = '100000';
