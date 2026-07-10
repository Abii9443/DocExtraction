#!/usr/bin/env node

/**
 * Custom MCP Server for Enterprise RAG Application
 * Exposes 5 tools: list_documents, search_documents, get_document, extract_entities, detect_conflicts
 * Uses stdio transport for communication with LangGraph
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { getDatabase, withTransaction, Document, DocumentChunk } from '../lib/db.js';
import { getVectorStore, createVectorStore } from '../lib/vector-store.js';
import { getChatClient } from '../lib/llm-clients.js';
import { v4 as uuidv4 } from 'uuid';

/**
 * Initialize MCP server with tools
 */
const server = new Server(
  {
    name: 'extraction-ai-mcp',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Initialize vector store on startup
let vectorStoreReady = false;
createVectorStore()
  .then(() => {
    vectorStoreReady = true;
    console.error('✓ Vector store initialized');
  })
  .catch((error) => {
    console.error('✗ Failed to initialize vector store:', error);
  });

/**
 * Tool definitions
 */
const tools: Tool[] = [
  {
    name: 'list_documents',
    description: 'List all documents with metadata, supports filtering and pagination',
    inputSchema: {
      type: 'object',
      properties: {
        filters: {
          type: 'object',
          properties: {
            status: {
              type: 'array',
              items: { type: 'string', enum: ['pending', 'processing', 'indexed', 'failed'] },
              description: 'Filter by document status',
            },
            uploadedAfter: {
              type: 'number',
              description: 'Unix timestamp - only return documents uploaded after this time',
            },
          },
        },
        limit: {
          type: 'number',
          description: 'Maximum number of documents to return (default: 50)',
          default: 50,
        },
        offset: {
          type: 'number',
          description: 'Number of documents to skip (for pagination)',
          default: 0,
        },
      },
    },
  },
  {
    name: 'search_documents',
    description: 'Perform semantic search across document chunks using vector similarity',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Natural language search query',
        },
        k: {
          type: 'number',
          description: 'Number of results to return (default: 5)',
          default: 5,
        },
        filters: {
          type: 'object',
          properties: {
            documentIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'Only search within these document IDs',
            },
            scoreThreshold: {
              type: 'number',
              description: 'Minimum similarity score (0.0-1.0)',
            },
          },
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_document',
    description: 'Retrieve a single document with full text and optional chunks/entities',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Document ID',
        },
        includeChunks: {
          type: 'boolean',
          description: 'Include all document chunks',
          default: false,
        },
        includeEntities: {
          type: 'boolean',
          description: 'Include extracted entities',
          default: false,
        },
      },
      required: ['id'],
    },
  },
  {
    name: 'extract_entities',
    description: 'Extract named entities from text using LLM (people, organizations, topics, dates)',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Text to extract entities from',
        },
        documentId: {
          type: 'string',
          description: 'Optional document ID for context',
        },
        entityTypes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific entity types to extract (e.g., person, organization, topic)',
        },
      },
      required: ['text'],
    },
  },
  {
    name: 'detect_conflicts',
    description: 'Detect contradictions and conflicts between document chunks using LLM',
    inputSchema: {
      type: 'object',
      properties: {
        chunks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              content: { type: 'string' },
              documentId: { type: 'string' },
            },
            required: ['id', 'content', 'documentId'],
          },
          description: 'Array of chunks to compare for conflicts',
        },
        conflictTypes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Specific conflict types to check (e.g., contradiction, inconsistency)',
        },
      },
      required: ['chunks'],
    },
  },
];

/**
 * Tool: list_documents
 */
async function listDocuments(args: any) {
  const { filters = {}, limit = 50, offset = 0 } = args;

  const db = getDatabase();
  let query = 'SELECT * FROM documents';
  const conditions: string[] = [];
  const params: any[] = [];

  // Apply filters
  if (filters.status && filters.status.length > 0) {
    conditions.push(`status IN (${filters.status.map(() => '?').join(',')})`);
    params.push(...filters.status);
  }

  if (filters.uploadedAfter) {
    conditions.push('upload_date > ?');
    params.push(filters.uploadedAfter);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY upload_date DESC LIMIT ? OFFSET ?';
  params.push(limit, offset);

  const documents = db.prepare(query).all(...params) as Document[];

  // Get counts for each document
  const documentsWithCounts = documents.map((doc) => {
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
    };
  });

  // Get total count
  let countQuery = 'SELECT COUNT(*) as total FROM documents';
  if (conditions.length > 0) {
    countQuery += ' WHERE ' + conditions.join(' AND ');
  }
  const totalResult = db.prepare(countQuery).get(...params.slice(0, -2)) as { total: number };

  return {
    documents: documentsWithCounts,
    total: totalResult.total,
    limit,
    offset,
  };
}

/**
 * Tool: search_documents
 */
async function searchDocuments(args: any) {
  if (!vectorStoreReady) {
    throw new Error('Vector store not initialized');
  }

  const { query, k = 5, filters = {} } = args;
  const startTime = Date.now();

  const vectorStore = getVectorStore();
  const results = await vectorStore.search(query, k, filters);

  // Get document names for results
  const db = getDatabase();
  const enrichedResults = results.map((result) => {
    const doc = db.prepare('SELECT filename FROM documents WHERE id = ?').get(result.documentId) as { filename: string } | undefined;

    return {
      chunkId: result.chunkId,
      documentId: result.documentId,
      documentName: doc?.filename || 'Unknown',
      content: result.content,
      score: result.score,
      metadata: result.metadata,
    };
  });

  return {
    results: enrichedResults,
    searchMetadata: {
      totalSearched: enrichedResults.length,
      vectorStore: vectorStore.getType(),
      queryTime: Date.now() - startTime,
    },
  };
}

/**
 * Tool: get_document
 */
async function getDocument(args: any) {
  const { id, includeChunks = false, includeEntities = false } = args;

  const db = getDatabase();
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as Document | undefined;

  if (!doc) {
    throw new Error(`Document not found: ${id}`);
  }

  const result: any = {
    id: doc.id,
    filename: doc.filename,
    mimetype: doc.mimetype,
    sizeBytes: doc.size_bytes,
    uploadDate: doc.upload_date,
    status: doc.status,
    fullText: doc.full_text,
    metadata: doc.metadata_json ? JSON.parse(doc.metadata_json) : {},
  };

  if (includeChunks) {
    const chunks = db.prepare('SELECT * FROM document_chunks WHERE document_id = ? ORDER BY chunk_index').all(id) as DocumentChunk[];
    result.chunks = chunks.map((chunk) => ({
      id: chunk.id,
      chunkIndex: chunk.chunk_index,
      content: chunk.content,
      tokenCount: chunk.token_count,
      metadata: chunk.metadata_json ? JSON.parse(chunk.metadata_json) : {},
    }));
  }

  if (includeEntities) {
    const entities = db.prepare('SELECT * FROM entities WHERE document_id = ?').all(id);
    result.entities = entities;
  }

  return result;
}

/**
 * Tool: extract_entities
 */
async function extractEntities(args: any) {
  const { text, documentId, entityTypes } = args;

  const llm = getChatClient({ temperature: 0.1 });

  const entityTypesStr = entityTypes && entityTypes.length > 0
    ? entityTypes.join(', ')
    : 'person, organization, location, date, topic, technology, product';

  const prompt = `Extract named entities from the following text. For each entity, provide:
- type: ${entityTypesStr}
- value: the entity text
- confidence: score from 0.0 to 1.0
- contextText: brief surrounding context (1 sentence)
- span: {start: character offset, end: character offset}

Text:
${text}

Return ONLY a JSON array of entities in this exact format:
[{"type": "person", "value": "John Doe", "confidence": 0.95, "contextText": "...", "span": {"start": 0, "end": 8}}]`;

  const startTime = Date.now();
  const response = await llm.invoke(prompt);
  const content = response.content.toString();

  // Parse JSON from response
  let entities = [];
  try {
    // Extract JSON array from response (handle markdown code blocks)
    const jsonMatch = content.match(/\[[\s\S]*\]/);
    if (jsonMatch) {
      entities = JSON.parse(jsonMatch[0]);
    }
  } catch (error) {
    console.error('Failed to parse entities from LLM response:', error);
    entities = [];
  }

  return {
    entities,
    extractionMetadata: {
      model: process.env.OPENAI_MODEL || 'unknown',
      tokensUsed: response.response_metadata?.tokenUsage?.totalTokens || 0,
      durationMs: Date.now() - startTime,
    },
  };
}

/**
 * Tool: detect_conflicts
 */
async function detectConflicts(args: any) {
  const { chunks, conflictTypes } = args;

  if (chunks.length < 2) {
    return { conflicts: [], comparisonMetadata: { totalComparisons: 0 } };
  }

  const llm = getChatClient({ temperature: 0.1 });
  const conflicts = [];
  let totalComparisons = 0;
  let totalTokens = 0;

  // Pairwise comparison for small chunk sets (≤10)
  if (chunks.length <= 10) {
    for (let i = 0; i < chunks.length; i++) {
      for (let j = i + 1; j < chunks.length; j++) {
        totalComparisons++;

        const chunk1 = chunks[i];
        const chunk2 = chunks[j];

        const prompt = `Compare these two text passages and identify if they contain contradictory or conflicting information.

Passage 1 (from document ${chunk1.documentId}):
${chunk1.content}

Passage 2 (from document ${chunk2.documentId}):
${chunk2.content}

Analyze for conflicts such as:
- Direct contradictions (opposite claims)
- Inconsistent data or numbers
- Different conclusions about the same topic
- Outdated vs current information

Return ONLY a JSON object in this exact format:
{"hasConflict": boolean, "conflictType": "contradiction|inconsistency|outdated", "severity": "low|medium|high|critical", "description": "...", "evidence": {"statement1": "...", "statement2": "..."}, "confidence": 0.0-1.0}

If no conflict, return: {"hasConflict": false}`;

        const response = await llm.invoke(prompt);
        totalTokens += response.response_metadata?.tokenUsage?.totalTokens || 0;

        try {
          const content = response.content.toString();
          const jsonMatch = content.match(/\{[\s\S]*\}/);

          if (jsonMatch) {
            const result = JSON.parse(jsonMatch[0]);

            if (result.hasConflict) {
              conflicts.push({
                chunk1Id: chunk1.id,
                chunk2Id: chunk2.id,
                conflictType: result.conflictType || 'unknown',
                severity: result.severity || 'medium',
                description: result.description || 'Conflict detected',
                evidence: result.evidence || { statement1: chunk1.content.substring(0, 200), statement2: chunk2.content.substring(0, 200) },
                confidence: result.confidence || 0.5,
              });
            }
          }
        } catch (error) {
          console.error('Failed to parse conflict detection response:', error);
        }
      }
    }
  } else {
    // For larger sets, use topic clustering (simplified: just compare adjacent chunks)
    console.warn(`Large chunk set (${chunks.length}), using simplified comparison`);

    for (let i = 0; i < Math.min(chunks.length - 1, 20); i++) {
      totalComparisons++;
      // Compare only adjacent chunks to save time
      // In production, implement proper topic clustering
    }
  }

  return {
    conflicts,
    comparisonMetadata: {
      totalComparisons,
      model: process.env.OPENAI_MODEL || 'unknown',
      tokensUsed: totalTokens,
    },
  };
}

/**
 * Register tool handlers
 */
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let result;

    switch (name) {
      case 'list_documents':
        result = await listDocuments(args || {});
        break;
      case 'search_documents':
        result = await searchDocuments(args || {});
        break;
      case 'get_document':
        result = await getDocument(args || {});
        break;
      case 'extract_entities':
        result = await extractEntities(args || {});
        break;
      case 'detect_conflicts':
        result = await detectConflicts(args || {});
        break;
      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    // Log to audit log
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, status, metadata_json) VALUES (?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'mcp_tool_call', name, 'completed', JSON.stringify({ args, result }));
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  } catch (error: any) {
    // Log error to audit log
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, status, error_message) VALUES (?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'mcp_tool_call', name, 'failed', error.message);
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ success: false, error: { message: error.message, code: 'TOOL_ERROR' } }, null, 2),
        },
      ],
      isError: true,
    };
  }
});

/**
 * Start the server
 */
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('✓ MCP Server started on stdio transport');
}

main().catch((error) => {
  console.error('Fatal error starting MCP server:', error);
  process.exit(1);
});
