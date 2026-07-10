import type { NextConfig } from 'next';

/**
 * Next.js configuration with production-ready security hardening
 * Includes: standalone output, CSP headers, HSTS, frame protection, XSS prevention
 */
const nextConfig: NextConfig = {
  // Standalone output for containerized deployments
  output: 'standalone',

  // Enable SWC minification for optimal bundle size
  swcMinify: true,

  // Remove console logs in production (except errors and warnings)
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production'
      ? { exclude: ['error', 'warn'] }
      : false,
  },

  // Disable X-Powered-By header to avoid revealing Next.js
  poweredByHeader: false,

  // Enable React strict mode for better development experience
  reactStrictMode: true,

  // Security headers configuration
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          // Content Security Policy (CSP) - strict policy for XSS prevention
          {
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              "script-src 'self' 'unsafe-eval' 'unsafe-inline'", // unsafe-inline needed for Next.js
              "style-src 'self' 'unsafe-inline'", // unsafe-inline needed for Tailwind
              "img-src 'self' data: blob:",
              "font-src 'self' data:",
              "connect-src 'self'",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join('; '),
          },
          // Prevent DNS prefetching for privacy
          {
            key: 'X-DNS-Prefetch-Control',
            value: 'off',
          },
          // HTTP Strict Transport Security (HSTS) - enforce HTTPS
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=31536000; includeSubDomains',
          },
          // Prevent clickjacking attacks
          {
            key: 'X-Frame-Options',
            value: 'DENY',
          },
          // Prevent MIME type sniffing
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
          // Referrer policy for privacy
          {
            key: 'Referrer-Policy',
            value: 'strict-origin-when-cross-origin',
          },
          // Permissions policy (formerly Feature-Policy)
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
        ],
      },
    ];
  },

  // Increase body size limit for document uploads (50MB)
  experimental: {
    serverActions: {
      bodySizeLimit: '50mb',
    },
  },
};

export default nextConfig;
