import { NextRequest, NextResponse } from 'next/server';

/**
 * Rate limiting store (in-memory for hackathon, replace with Redis for production)
 * Maps IP addresses to request timestamps
 */
const rateLimitStore = new Map<string, number[]>();

/**
 * Rate limiting configuration
 */
const RATE_LIMIT = {
  windowMs: 60 * 60 * 1000, // 1 hour window
  maxRequests: 100, // 100 requests per hour per IP
};

/**
 * Clean up old rate limit entries (older than window)
 */
function cleanupRateLimitStore() {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT.windowMs;

  for (const [ip, timestamps] of rateLimitStore.entries()) {
    const validTimestamps = timestamps.filter(ts => ts > cutoff);
    if (validTimestamps.length === 0) {
      rateLimitStore.delete(ip);
    } else {
      rateLimitStore.set(ip, validTimestamps);
    }
  }
}

/**
 * Check rate limit for an IP address
 * Returns true if rate limit exceeded
 */
function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT.windowMs;

  // Get existing timestamps for this IP
  const timestamps = rateLimitStore.get(ip) || [];

  // Filter to only recent requests within the time window
  const recentTimestamps = timestamps.filter(ts => ts > cutoff);

  // Check if limit exceeded
  if (recentTimestamps.length >= RATE_LIMIT.maxRequests) {
    return true;
  }

  // Add current timestamp
  recentTimestamps.push(now);
  rateLimitStore.set(ip, recentTimestamps);

  return false;
}

/**
 * Middleware for API route protection and rate limiting
 * Applied to all /api/* routes
 */
export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Only apply to API routes
  if (pathname.startsWith('/api/')) {
    // Get client IP address
    const ip = req.ip ??
              req.headers.get('x-forwarded-for')?.split(',')[0].trim() ??
              req.headers.get('x-real-ip') ??
              'unknown';

    // Clean up old entries periodically (simple approach)
    if (Math.random() < 0.01) { // 1% chance per request
      cleanupRateLimitStore();
    }

    // Check rate limit
    if (checkRateLimit(ip)) {
      return new Response(
        JSON.stringify({
          error: 'Rate limit exceeded',
          message: `Too many requests. Limit: ${RATE_LIMIT.maxRequests} requests per hour.`,
        }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            'Retry-After': String(Math.ceil(RATE_LIMIT.windowMs / 1000)),
          },
        }
      );
    }

    // Optional: Add authentication check here if needed
    // const authHeader = req.headers.get('authorization');
    // if (requiresAuth(pathname) && !authHeader) {
    //   return new Response('Unauthorized', { status: 401 });
    // }

    // Add rate limit headers to response
    const response = NextResponse.next();
    const timestamps = rateLimitStore.get(ip) || [];
    const remaining = Math.max(0, RATE_LIMIT.maxRequests - timestamps.length);

    response.headers.set('X-RateLimit-Limit', String(RATE_LIMIT.maxRequests));
    response.headers.set('X-RateLimit-Remaining', String(remaining));
    response.headers.set('X-RateLimit-Reset', String(Date.now() + RATE_LIMIT.windowMs));

    return response;
  }

  return NextResponse.next();
}

/**
 * Middleware configuration
 * Only runs on /api/* routes
 */
export const config = {
  matcher: '/api/:path*',
};
