import { NextRequest, NextResponse } from 'next/server';
import { getDatabase } from '@/lib/db';
import { getChatClient } from '@/lib/llm-clients';

/**
 * POST /api/executive-summary
 * Generate executive summary across all documents
 */
export async function POST(req: NextRequest) {
  try {
    const db = getDatabase();

    // Get all indexed documents
    const documents = db.prepare(
      'SELECT id, filename, full_text, metadata_json FROM documents WHERE status = ?'
    ).all('indexed') as any[];

    if (documents.length === 0) {
      return NextResponse.json({
        error: 'No indexed documents found',
        message: 'Please upload and index documents first',
      }, { status: 400 });
    }

    // Get all conflicts
    const conflicts = db.prepare(`
      SELECT c.*,
        d1.filename as doc1_name,
        d2.filename as doc2_name,
        ch1.content as chunk1_content,
        ch2.content as chunk2_content
      FROM conflicts c
      JOIN document_chunks ch1 ON c.chunk_id_1 = ch1.id
      JOIN document_chunks ch2 ON c.chunk_id_2 = ch2.id
      JOIN documents d1 ON ch1.document_id = d1.id
      JOIN documents d2 ON ch2.document_id = d2.id
      ORDER BY c.created_at DESC
    `).all() as any[];

    // Get entity relationships
    const relationships = db.prepare(`
      SELECT er.*,
        e1.entity_value as entity1_value,
        e2.entity_value as entity2_value,
        e1.entity_type as entity1_type,
        e2.entity_type as entity2_type
      FROM entity_relationships er
      JOIN entities e1 ON er.entity_id_1 = e1.id
      JOIN entities e2 ON er.entity_id_2 = e2.id
      WHERE er.relationship_type = 'conflicts_with'
      ORDER BY er.confidence DESC
      LIMIT 10
    `).all() as any[];

    // Generate executive summary using LLM
    const llm = getChatClient({ temperature: 0.7, maxTokens: 2048 });

    const documentsContext = documents.map((doc, idx) =>
      `Document ${idx + 1}: ${doc.filename}\n${doc.full_text?.substring(0, 1000) || 'No content'}`
    ).join('\n\n---\n\n');

    const conflictsContext = conflicts.length > 0
      ? `\n\nCONFLICTS DETECTED:\n${conflicts.map(c =>
          `- ${c.severity.toUpperCase()}: ${c.description} (between ${c.doc1_name} and ${c.doc2_name})`
        ).join('\n')}`
      : '';

    const prompt = `Generate an executive summary for the following ${documents.length} business documents.

DOCUMENTS:
${documentsContext}
${conflictsContext}

Provide a comprehensive executive summary including:
1. Key Findings (3-5 bullet points)
2. Critical Insights (2-3 paragraphs)
3. Identified Risks or Conflicts (if any)
4. Strategic Recommendations (3-5 actionable items)
5. Next Steps

Format as markdown with clear sections.`;

    const response = await llm.invoke(prompt);
    const summaryText = response.content.toString();

    // Build structured response
    const summary = {
      generatedAt: new Date().toISOString(),
      documentsAnalyzed: documents.length,
      conflictsFound: conflicts.length,
      summary: summaryText,
      documents: documents.map(d => ({
        id: d.id,
        filename: d.filename,
        metadata: d.metadata_json ? JSON.parse(d.metadata_json) : {},
      })),
      conflicts: conflicts.map(c => ({
        severity: c.severity,
        description: c.description,
        documents: [c.doc1_name, c.doc2_name],
        type: c.conflict_type,
      })),
      keyRelationships: relationships.map(r => ({
        entity1: `${r.entity1_value} (${r.entity1_type})`,
        entity2: `${r.entity2_value} (${r.entity2_type})`,
        relationship: r.relationship_type,
        confidence: r.confidence,
      })),
    };

    return NextResponse.json(summary);
  } catch (error: any) {
    console.error('Executive summary error:', error);
    return NextResponse.json(
      { error: 'Failed to generate executive summary', details: error.message },
      { status: 500 }
    );
  }
}

/**
 * GET /api/executive-summary
 * Endpoint information
 */
export async function GET() {
  return NextResponse.json({
    endpoint: '/api/executive-summary',
    methods: ['POST'],
    description: 'Generate cross-document executive summary with conflict analysis',
  });
}
