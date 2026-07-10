import { NextRequest } from 'next/server';
import { executeQueryGraph } from '@/lib/graphs/query-graph';
import { z } from 'zod';

/**
 * Request validation schema
 */
const QueryRequestSchema = z.object({
  query: z.string().min(1, 'Query cannot be empty').max(1000, 'Query too long'),
  options: z.object({
    maxSources: z.number().min(1).max(20).optional(),
    includeConflictDetection: z.boolean().optional(),
  }).optional(),
});

/**
 * POST /api/chat
 * Query documents with Server-Sent Events streaming
 */
export async function POST(req: NextRequest) {
  try {
    // Parse and validate request body
    const body = await req.json();
    const validation = QueryRequestSchema.safeParse(body);

    if (!validation.success) {
      return new Response(
        JSON.stringify({ error: 'Invalid request', details: validation.error.issues }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const { query, options } = validation.data;

    // Create SSE stream
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        try {
          // Execute query graph with streaming
          for await (const event of executeQueryGraph({ query, options })) {
            // Send SSE event
            const data = `data: ${JSON.stringify(event)}\n\n`;
            controller.enqueue(encoder.encode(data));
          }

          // Close stream
          controller.close();
        } catch (error: any) {
          // Send error event
          const errorEvent = {
            type: 'error',
            data: { message: error.message },
            timestamp: new Date().toISOString(),
          };
          const data = `data: ${JSON.stringify(errorEvent)}\n\n`;
          controller.enqueue(encoder.encode(data));
          controller.close();
        }
      },
    });

    // Return SSE response
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no', // Disable buffering in nginx
      },
    });
  } catch (error: any) {
    console.error('Chat API error:', error);
    return new Response(
      JSON.stringify({ error: 'Query failed', details: error.message }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}

/**
 * GET /api/chat
 * Endpoint information
 */
export async function GET() {
  return new Response(
    JSON.stringify({
      endpoint: '/api/chat',
      methods: ['POST'],
      description: 'Query documents with streaming responses',
      requestFormat: {
        query: 'string (required)',
        options: {
          maxSources: 'number (1-20, optional)',
          includeConflictDetection: 'boolean (optional)',
        },
      },
      responseFormat: 'Server-Sent Events (SSE)',
    }),
    { headers: { 'Content-Type': 'application/json' } }
  );
}
