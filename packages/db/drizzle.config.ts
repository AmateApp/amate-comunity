import { defineConfig } from 'drizzle-kit';
import { config } from 'dotenv';
config({ path: '../../.env.local' });
export default defineConfig({ dialect: 'postgresql', schema: './src/schema.ts', out: './migrations', dbCredentials: { url: process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_DIRECT_URL || process.env.DATABASE_URL || '' } });
