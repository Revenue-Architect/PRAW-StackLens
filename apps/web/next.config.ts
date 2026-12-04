import path from 'node:path';
import type { NextConfig } from 'next';

// The app imports docs/*.json and docs/DATABASE-SCHEMA.sql from the repo root, so the root is the tracing root.
const repoRoot = path.resolve(process.cwd(), '../..');

const config: NextConfig = {
  outputFileTracingRoot: repoRoot,
  outputFileTracingIncludes: { '/**': ['../../docs/**/*', './data/**/*'] },
  turbopack: { root: repoRoot },
  serverExternalPackages: ['pg', 'pg-boss'],
  poweredByHeader: false,
};

export default config;
