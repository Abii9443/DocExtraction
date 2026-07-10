import { NextRequest, NextResponse } from 'next/server';
import { getDatabase, withTransaction } from '@/lib/db';
import { validateFile } from '@/lib/parsers';
import { executeIngestionGraph } from '@/lib/graphs/ingest-graph';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';

/**
 * POST /api/upload
 * Upload document and trigger ingestion pipeline
 */
export async function POST(req: NextRequest) {
  try {
    // Parse multipart form data
    const formData = await req.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json(
        { error: 'No file provided' },
        { status: 400 }
      );
    }

    // Validate file
    const validation = validateFile(file.type, file.size, file.name);
    if (!validation.valid) {
      return NextResponse.json(
        { error: validation.error },
        { status: 400 }
      );
    }

    // Convert file to buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Generate document ID
    const documentId = uuidv4();
    const uploadDate = Math.floor(Date.now() / 1000);

    // Create initial document record
    withTransaction((db) => {
      db.prepare(
        `INSERT INTO documents (
          id, filename, mimetype, size_bytes, upload_date, status
        ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        documentId,
        file.name,
        file.type,
        file.size,
        uploadDate,
        'pending'
      );

      // Log upload to audit log
      db.prepare(
        'INSERT INTO audit_log (id, event_type, entity_type, entity_id, status) VALUES (?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'document_upload', 'document', documentId, 'started');
    });

    // Execute ingestion graph asynchronously
    // In production, use a job queue (BullMQ, etc.)
    executeIngestionGraph({
      documentId,
      filename: file.name,
      fileBuffer: buffer,
      mimetype: file.type,
    }).catch((error) => {
      console.error('Ingestion graph error:', error);

      // Update document status on error
      withTransaction((db) => {
        db.prepare(
          'UPDATE documents SET status = ?, error_message = ?, updated_at = ? WHERE id = ?'
        ).run('failed', error.message, Math.floor(Date.now() / 1000), documentId);
      });
    });

    return NextResponse.json({
      documentId,
      filename: file.name,
      status: 'processing',
      message: 'Document uploaded successfully and is being processed',
    });
  } catch (error: any) {
    console.error('Upload error:', error);
    return NextResponse.json(
      { error: 'Upload failed', details: error.message },
      { status: 500 }
    );
  }
}

/**
 * GET /api/upload
 * Get upload status (not typically needed, but useful for debugging)
 */
export async function GET(req: NextRequest) {
  return NextResponse.json({
    endpoint: '/api/upload',
    methods: ['POST'],
    description: 'Upload document for ingestion',
  });
}
