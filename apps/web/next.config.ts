import type { NextConfig } from "next";
import { config } from "dotenv";
import { resolve } from "node:path";

config({ path: resolve(process.cwd(), "../../.env.local"), quiet: true });

const pnpmStore = "../../node_modules/.pnpm";
const standalone = process.env.AMATE_STANDALONE === '1';
const localDockerDev = ['self-hosted', 'community'].includes(process.env.AMATE_EDITION ?? '') && process.env.NODE_ENV === 'development';

const onnxRuntime = [
  `${pnpmStore}/@huggingface+transformers@*/node_modules/onnxruntime-node`,
  `${pnpmStore}/onnxruntime-node@*/node_modules/onnxruntime-common`,
];

const knowledgeRuntime = ["./.models/Xenova/paraphrase-multilingual-MiniLM-L12-v2/**/*", ...onnxRuntime];

const nextConfig: NextConfig = {
  // The disposable Playwright build has a required parallel typegen/tsc job.
  ...(process.env.GITHUB_ACTIONS === 'true' && process.env.AMATE_CI_SEPARATE_TYPECHECK === '1' && {
    typescript: { ignoreBuildErrors: true },
  }),
  ...(standalone && {
    output: 'standalone',
    outputFileTracingRoot: resolve(process.cwd(), '../..'),
  }),
  experimental: {
    ...(standalone && { cpus: 2 }),
    ...(localDockerDev && { turbopackFileSystemCacheForDev: false }),
  },
  // Docker Desktop can coalesce host create/rename/delete events on bind mounts.
  ...(localDockerDev && { watchOptions: { pollIntervalMs: 1500 } }),
  transpilePackages: ["@amate/editor", "@amate/db", "@amate/storage"],
  // Use the same Yjs constructors in server-rendered pages and API routes.
  serverExternalPackages: ["yjs"],
  poweredByHeader: false,
  async headers() {
    const staging = process.env.AMATE_MODE === 'development';
    return [...['/app', '/pair', '/invitation', '/sign-in', '/sign-up'].map(source => ({ source, headers: [
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
    ] })), { source: '/application-engine/:version/worker.js', headers: [
      { key: 'Content-Security-Policy', value: "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'" },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ] }, ...(staging ? [{ source: '/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] }] : []), { source: '/sw.js', headers: [
      { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
      { key: 'Service-Worker-Allowed', value: '/' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
    ] }];
  },
  // The knowledge engine embeds text inside the MCP function. Neither the model
  // (read from disk) nor the ONNX runtime (loaded through createRequire, with a
  // native binary chosen by platform) is visible to file tracing. Following the
  // links includes the whole runtime package; `scripts/fetch-embedding-model.ts`
  // prunes other platforms' binaries on Vercel first.
  outputFileTracingIncludes: {
    '/api/**': ['./public/brand/amate_horizontal*.png'],
    "/mcp": knowledgeRuntime,
    "/api/\\[...path\\]": knowledgeRuntime,
    "/api/workspaces/*/scriba": knowledgeRuntime,
    "/api/workspaces/*/scriba/dictation": onnxRuntime,
    "/api/notifications/dispatch": knowledgeRuntime,
  },
};

export default nextConfig;
