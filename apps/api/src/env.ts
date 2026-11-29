import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  PORT: z.coerce.number().int().default(8787),
  /** Comma-separated list of allowed front-end origins, or * for any (demo only). */
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  /** Protects /api/admin/*. If unset, admin routes are disabled. */
  ADMIN_API_KEY: z.string().min(16).optional(),
  /** Set to "true" for managed DBs that require TLS (Neon, Supabase). */
  DATABASE_SSL: z.enum(['true', 'false']).default('false'),
  RATE_LIMIT_PER_MIN: z.coerce.number().int().default(300),
});

export const env = EnvSchema.parse(process.env);
