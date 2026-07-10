import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/db';

/**
 * GET /api/documents
 * List all documents with optional filtering
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');
    const limit = parseInt(searchParams.get('limit') || '50');
    const offset = parseInt(searchParams.get('offset') || '0');

    const db = getDatabase();

    // Build query
    let query = 'SELECT * FROM documents';
    const params: any[] = [];

    if (status) {
      query += ' WHERE status = ?';
      params.push(status);
    }

    query += ' ORDER BY upload_date DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const documents = db.prepare(query).all(...params);

    // Get counts
    const countQuery = status ? 'SELECT COUNT(*) as total FROM documents WHERE status = ?' : 'SELECT COUNT(*) as total FROM documents';
    const countParams = status ? [status] : [];
    const { total } = db.prepare(countQuery).get(...countParams) as { total: number };

    // Enrich with chunk and entity counts
    const enrichedDocuments = documents.map((doc: any) => {
      const chunkCount = db.prepare('SELECT COUNT(*) as count FROM document_chunks WHERE document_id = ?').get(doc.id) as { count: number };
      const entityCount = db.prepare('SELECT COUNT(*) as count FROM entities WHERE document_id = ?').get(doc.id) as { count: number };

      return {
        id: doc.id,
        filename: doc.filename,
        mimetype: doc.mimetype,
        sizeBytes: doc.size_bytes,
        uploadDate: doc.upload_date,
        status: doc.status,
        errorMessage: doc.error_message,
        chunkCount: chunkCount.count,
        entityCount: entityCount.count,
        createdAt: doc.created_at,
        updatedAt: doc.updated_at,
      };
    });

    return NextResponse.json({
      documents: enrichedDocuments,
      pagination: {
        total,
        limit,
        offset,
        hasMore: offset + limit < total,
      },
    });
  } catch (error: any) {
    console.error('Documents API error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch documents', details: error.message },
      { status: 500 }
    );
  }
}
