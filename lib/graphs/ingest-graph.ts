import { StateGraph } from '@langgraph/sdk';
import { parseDocument } from '../parsers/index';
import { chunkText, extractChunkMetadata } from '../chunking';
import { getVectorStore } from '../vector-store';
import { getDatabase, withTransaction } from '../db';
import { v4 as uuidv4 } from 'uuid';

/**
 * Ingestion Graph State
 * Flows through: parse → chunk → embed → extract_entities → persist
 */
export interface IngestionGraphState {
  // Input
  documentId: string;
  filename: string;
  fileBuffer: Buffer;
  mimetype: string;
  uploaderId?: string;

  // Parse node output
  extractedText?: string;
  documentMetadata?: Record<string, any>;

  // Chunk node output
  chunks?: Array<{
    id: string;
    content: string;
    tokenCount: number;
    startChar: number;
    endChar: number;
    metadata: Record<string, any>;
  }>;

  // Embed node output (vector IDs from vector store)
  embeddings?: Array<{
    chunkId: string;
    vectorId: string;
  }>;

  // Extract entities node output
  entities?: Array<{
    type: string;
    value: string;
    confidence: number;
    contextText: string;
  }>;

  // Persist node output
  persistSuccess?: boolean;

  // Error handling
  errors: Array<{
    node: string;
    message: string;
    timestamp: string;
  }>;

  // Metadata
  startTime: number;
  currentNode: string;
  nodeHistory: string[];
}

/**
 * Parse Node: Extract text from document
 */
async function parseNode(state: IngestionGraphState): Promise<Partial<IngestionGraphState>> {
  const startTime = Date.now();

  // Update document status to processing
  withTransaction((db) => {
    db.prepare('UPDATE documents SET status = ?, updated_at = ? WHERE id = ?')
      .run('processing', Math.floor(Date.now() / 1000), state.documentId);
  });

  // Log node start to audit log
  withTransaction((db) => {
    db.prepare(
      'INSERT INTO audit_log (id, event_type, event_subtype, entity_type, entity_id, status) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(uuidv4(), 'graph_execution', 'parse', 'document', state.documentId, 'started');
  });

  try {
    const result = await parseDocument(state.fileBuffer, state.mimetype, state.filename);

    if ('success' in result && !result.success) {
      throw new Error(result.error);
    }

    const parsed = result as { text: string; metadata: Record<string, any> };

    // Log success
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_type, entity_id, status, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'graph_execution', 'parse', 'document', state.documentId, 'completed', Date.now() - startTime);
    });

    return {
      extractedText: parsed.text,
      documentMetadata: parsed.metadata,
      currentNode: 'parse',
      nodeHistory: [...state.nodeHistory, 'parse'],
    };
  } catch (error: any) {
    const errorMsg = `Parse failed: ${error.message}`;

    // Log error
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_type, entity_id, status, error_message, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'graph_execution', 'parse', 'document', state.documentId, 'failed', errorMsg, Date.now() - startTime);

      // Update document status
      db.prepare('UPDATE documents SET status = ?, error_message = ?, updated_at = ? WHERE id = ?')
        .run('failed', errorMsg, Math.floor(Date.now() / 1000), state.documentId);
    });

    return {
      errors: [...state.errors, { node: 'parse', message: errorMsg, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Chunk Node: Split text into semantic chunks
 */
async function chunkNode(state: IngestionGraphState): Promise<Partial<IngestionGraphState>> {
  const startTime = Date.now();

  if (!state.extractedText) {
    return {
      errors: [...state.errors, { node: 'chunk', message: 'No extracted text available', timestamp: new Date().toISOString() }],
    };
  }

  try {
    const textChunks = chunkText(state.extractedText);

    const chunks = textChunks.map((chunk) => ({
      id: uuidv4(),
      content: chunk.content,
      tokenCount: chunk.tokenCount,
      startChar: chunk.startChar,
      endChar: chunk.endChar,
      metadata: extractChunkMetadata(chunk, state.extractedText!),
    }));

    // Log success
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_type, entity_id, status, duration_ms, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        uuidv4(),
        'graph_execution',
        'chunk',
        'document',
        state.documentId,
        'completed',
        Date.now() - startTime,
        JSON.stringify({ chunkCount: chunks.length })
      );
    });

    return {
      chunks,
      currentNode: 'chunk',
      nodeHistory: [...state.nodeHistory, 'chunk'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'chunk', message: error.message, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Embed Node: Generate vector embeddings
 */
async function embedNode(state: IngestionGraphState): Promise<Partial<IngestionGraphState>> {
  const startTime = Date.now();

  if (!state.chunks || state.chunks.length === 0) {
    return {
      errors: [...state.errors, { node: 'embed', message: 'No chunks available for embedding', timestamp: new Date().toISOString() }],
    };
  }

  try {
    const vectorStore = getVectorStore();

    // Prepare chunks for upsertion
    const chunksForVector = state.chunks.map((chunk) => ({
      id: chunk.id,
      documentId: state.documentId,
      content: chunk.content,
      metadata: chunk.metadata,
    }));

    // Upsert to vector store
    const vectorIds = await vectorStore.upsert(chunksForVector);

    const embeddings = vectorIds.map((vectorId, index) => ({
      chunkId: state.chunks![index].id,
      vectorId,
    }));

    // Log success
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_type, entity_id, status, duration_ms, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        uuidv4(),
        'graph_execution',
        'embed',
        'document',
        state.documentId,
        'completed',
        Date.now() - startTime,
        JSON.stringify({ embeddingCount: embeddings.length, vectorStore: vectorStore.getType() })
      );
    });

    return {
      embeddings,
      currentNode: 'embed',
      nodeHistory: [...state.nodeHistory, 'embed'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'embed', message: error.message, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Extract Entities Node: Call MCP tool for entity extraction
 */
async function extractEntitiesNode(state: IngestionGraphState): Promise<Partial<IngestionGraphState>> {
  const startTime = Date.now();

  if (!state.extractedText) {
    return {
      errors: [...state.errors, { node: 'extract_entities', message: 'No text for entity extraction', timestamp: new Date().toISOString() }],
    };
  }

  try {
    // For hackathon: simplified entity extraction without MCP call
    // In production, this would call the MCP extract_entities tool
    // For now, extract entities from first 5000 characters as a sample
    const sampleText = state.extractedText.substring(0, 5000);

    // Simple regex-based entity extraction (placeholder for MCP call)
    const entities: Array<{ type: string; value: string; confidence: number; contextText: string }> = [];

    // Extract capitalized words as potential entities
    const words = sampleText.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/g) || [];
    const uniqueWords = [...new Set(words)];

    uniqueWords.slice(0, 20).forEach((word) => {
      entities.push({
        type: 'topic',
        value: word,
        confidence: 0.7,
        contextText: `Extracted from document: ${word}`,
      });
    });

    // Log success
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_type, entity_id, status, duration_ms, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        uuidv4(),
        'graph_execution',
        'extract_entities',
        'document',
        state.documentId,
        'completed',
        Date.now() - startTime,
        JSON.stringify({ entityCount: entities.length })
      );
    });

    return {
      entities,
      currentNode: 'extract_entities',
      nodeHistory: [...state.nodeHistory, 'extract_entities'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'extract_entities', message: error.message, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Persist Node: Save everything to database
 */
async function persistNode(state: IngestionGraphState): Promise<Partial<IngestionGraphState>> {
  const startTime = Date.now();

  try {
    withTransaction((db) => {
      // Update document with full text and metadata
      db.prepare(
        'UPDATE documents SET full_text = ?, metadata_json = ?, status = ?, updated_at = ? WHERE id = ?'
      ).run(
        state.extractedText || '',
        JSON.stringify(state.documentMetadata || {}),
        'indexed',
        Math.floor(Date.now() / 1000),
        state.documentId
      );

      // Insert chunks
      const chunkStmt = db.prepare(
        'INSERT INTO document_chunks (id, document_id, chunk_index, content, token_count, start_char, end_char, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );

      state.chunks?.forEach((chunk, index) => {
        chunkStmt.run(
          chunk.id,
          state.documentId,
          index,
          chunk.content,
          chunk.tokenCount,
          chunk.startChar,
          chunk.endChar,
          JSON.stringify(chunk.metadata)
        );
      });

      // Insert entities
      const entityStmt = db.prepare(
        'INSERT INTO entities (id, document_id, entity_type, entity_value, confidence, context_text) VALUES (?, ?, ?, ?, ?, ?)'
      );

      state.entities?.forEach((entity) => {
        entityStmt.run(
          uuidv4(),
          state.documentId,
          entity.type,
          entity.value,
          entity.confidence,
          entity.contextText
        );
      });

      // Log success
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_type, entity_id, status, duration_ms, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        uuidv4(),
        'graph_execution',
        'persist',
        'document',
        state.documentId,
        'completed',
        Date.now() - startTime,
        JSON.stringify({
          chunkCount: state.chunks?.length || 0,
          entityCount: state.entities?.length || 0,
        })
      );
    });

    return {
      persistSuccess: true,
      currentNode: 'persist',
      nodeHistory: [...state.nodeHistory, 'persist'],
    };
  } catch (error: any) {
    // Mark document as failed
    withTransaction((db) => {
      db.prepare('UPDATE documents SET status = ?, error_message = ?, updated_at = ? WHERE id = ?')
        .run('failed', `Persist failed: ${error.message}`, Math.floor(Date.now() / 1000), state.documentId);
    });

    return {
      errors: [...state.errors, { node: 'persist', message: error.message, timestamp: new Date().toISOString() }],
      persistSuccess: false,
    };
  }
}

/**
 * Build and execute the ingestion graph
 */
export async function executeIngestionGraph(input: {
  documentId: string;
  filename: string;
  fileBuffer: Buffer;
  mimetype: string;
  uploaderId?: string;
}): Promise<IngestionGraphState> {
  // Initialize state
  const initialState: IngestionGraphState = {
    ...input,
    errors: [],
    startTime: Date.now(),
    currentNode: 'start',
    nodeHistory: [],
  };

  // Execute nodes sequentially (simplified for hackathon)
  // In production, use LangGraph's StateGraph for proper orchestration
  let state = initialState;

  // Parse
  const parseResult = await parseNode(state);
  state = { ...state, ...parseResult };

  if (state.errors.length > 0) {
    return state;
  }

  // Chunk
  const chunkResult = await chunkNode(state);
  state = { ...state, ...chunkResult };

  if (state.errors.length > 0) {
    return state;
  }

  // Embed
  const embedResult = await embedNode(state);
  state = { ...state, ...embedResult };

  if (state.errors.length > 0) {
    return state;
  }

  // Extract entities
  const entitiesResult = await extractEntitiesNode(state);
  state = { ...state, ...entitiesResult };

  // Persist (always run, even if entity extraction fails)
  const persistResult = await persistNode(state);
  state = { ...state, ...persistResult };

  return state;
}
