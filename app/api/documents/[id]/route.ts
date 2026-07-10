import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/db';

/**
 * GET /api/documents/[id]
 * Get single document with full details
 */
export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { id } = params;
    const db = getDatabase();

    // Get document
    const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(id);

    if (!doc) {
      return NextResponse.json(
        { error: 'Document not found' },
        { status: 404 }
      );
    }

    // Get chunks
    const chunks = db.prepare(
      'SELECT id, chunk_index, content, token_count, metadata_json FROM document_chunks WHERE document_id = ? ORDER BY chunk_index'
    ).all(id);

    // Get entities
    const entities = db.prepare(
      'SELECT * FROM entities WHERE document_id = ?'
    ).all(id);

    const document: any = doc;

    return NextResponse.json({
      id: document.id,
      filename: document.filename,
      mimetype: document.mimetype,
      sizeBytes: document.size_bytes,
      uploadDate: document.upload_date,
      status: document.status,
      errorMessage: document.error_message,
      fullText: document.full_text,
      metadata: document.metadata_json ? JSON.parse(document.metadata_json) : {},
      chunks,
      entities,
      createdAt: document.created_at,
      updatedAt: document.updated_at,
    });
  } catch (error: any) {
    console.error('Document API error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch document', details: error.message },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/documents/[id]
 * Delete document and all associated data
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { id } = params;
    const db = getDatabase();

    // Check if document exists
    const doc = db.prepare('SELECT id FROM documents WHERE id = ?').get(id);

    if (!doc) {
      return NextResponse.json(
        { error: 'Document not found' },
        { status: 404 }
      );
    }

    // Delete from vector store
    const { getVectorStore } = await import('@/lib/vector-store');
    try {
      const vectorStore = getVectorStore();
      await vectorStore.deleteByDocument(id);
    } catch (error) {
      console.error('Vector store deletion error:', error);
    }

    // Delete from database (cascades to chunks, entities, etc.)
    db.prepare('DELETE FROM documents WHERE id = ?').run(id);

    return NextResponse.json({
      success: true,
      message: 'Document deleted successfully',
    });
  } catch (error: any) {
    console.error('Document deletion error:', error);
    return NextResponse.json(
      { error: 'Failed to delete document', details: error.message },
      { status: 500 }
    );
  }
}
