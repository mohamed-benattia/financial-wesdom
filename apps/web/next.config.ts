import type { NextConfig } from 'next';

const securityHeaders = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
];

const nextConfig: NextConfig = {
  // The engine is published as TypeScript source inside the monorepo.
  transpilePackages: ['@fcc/engine'],
  // Native/WASM or Node-specific server packages are loaded with require() instead of bundled.
  serverExternalPackages: ['@electric-sql/pglite', 'postgres', 'exceljs', 'qrcode'],
  poweredByHeader: false,
  // Dev only: forwarding browser console output writes .next/dev/logs on every page load, which
  // (with a production build present in .next) re-triggered Turbopack and reloaded pages in a loop.
  // Browser errors stay visible in the browser console and are checked by the E2E test.
  logging: { browserToTerminal: false },
  // Standalone output makes the Docker image small and self-contained.
  output: process.env.NEXT_OUTPUT === 'standalone' ? 'standalone' : undefined,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
  experimental: {
    serverActions: { bodySizeLimit: '15mb' }, // statement & workbook imports
  },
};

export default nextConfig;
