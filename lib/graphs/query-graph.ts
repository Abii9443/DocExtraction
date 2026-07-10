import { getVectorStore } from '../vector-store';
import { getDatabase, withTransaction } from '../db';
import { getChatClient } from '../llm-clients';
import { v4 as uuidv4 } from 'uuid';

/**
 * Query Graph State
 * Flows through: retrieve → synthesize → detect_conflicts (conditional) → recommend → cite
 */
export interface QueryGraphState {
  // Input
  queryId: string;
  query: string;
  userId?: string;
  options?: {
    maxSources?: number;
    includeConflictDetection?: boolean;
  };

  // Retrieve node output
  retrievedChunks?: Array<{
    chunkId: string;
    documentId: string;
    documentName: string;
    content: string;
    score: number;
    metadata: {
      filename?: string;
      chunkIndex: number;
      pageNum?: number;
    };
  }>;
  retrievalMetadata?: {
    totalResults: number;
    uniqueDocuments: number;
    vectorStore: string;
  };

  // Synthesize node output
  synthesis?: {
    answer: string;
    reasoning: string;
    confidence: number;
    sourceChunkIds: string[];
  };

  // Detect conflicts node output (conditional)
  conflicts?: Array<{
    chunk1Id: string;
    chunk2Id: string;
    conflictType: string;
    severity: string;
    description: string;
    evidence: {
      statement1: string;
      statement2: string;
    };
  }>;
  conflictDetectionTriggered?: boolean;

  // Recommend node output
  recommendations?: Array<{
    action: string;
    rationale: string;
    priority: 'high' | 'medium' | 'low';
    affectedDocuments: string[];
  }>;

  // Cite node output
  citations?: Array<{
    claimText: string;
    sourceDocumentId: string;
    sourceDocumentName: string;
    chunkId: string;
    pageNumber?: number;
    confidence: number;
  }>;

  // Final output
  finalAnswer?: {
    text: string;
    citations: Array<any>;
    recommendations: Array<any>;
    conflicts?: Array<any>;
    metadata: {
      sourcesUsed: number;
      durationMs: number;
    };
  };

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
 * Retrieve Node: Semantic search for relevant chunks
 */
async function retrieveNode(state: QueryGraphState): Promise<Partial<QueryGraphState>> {
  const startTime = Date.now();

  try {
    const vectorStore = getVectorStore();
    const k = state.options?.maxSources || 5;

    const results = await vectorStore.search(state.query, k);

    const uniqueDocuments = new Set(results.map((r) => r.documentId));

    // Get document filenames
    const db = getDatabase();
    const enrichedResults = results.map((result) => {
      const doc = db.prepare('SELECT filename FROM documents WHERE id = ?').get(result.documentId) as { filename: string } | undefined;

      return {
        ...result,
        documentName: doc?.filename || 'Unknown',
      };
    });

    // Log to audit
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_id, status, duration_ms, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        uuidv4(),
        'graph_execution',
        'retrieve',
        state.queryId,
        'completed',
        Date.now() - startTime,
        JSON.stringify({ resultsCount: results.length, uniqueDocuments: uniqueDocuments.size })
      );
    });

    return {
      retrievedChunks: enrichedResults,
      retrievalMetadata: {
        totalResults: results.length,
        uniqueDocuments: uniqueDocuments.size,
        vectorStore: vectorStore.getType(),
      },
      currentNode: 'retrieve',
      nodeHistory: [...state.nodeHistory, 'retrieve'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'retrieve', message: error.message, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Synthesize Node: Generate answer from retrieved chunks
 */
async function synthesizeNode(state: QueryGraphState): Promise<Partial<QueryGraphState>> {
  const startTime = Date.now();

  if (!state.retrievedChunks || state.retrievedChunks.length === 0) {
    return {
      synthesis: {
        answer: 'No relevant information found in the documents.',
        reasoning: 'The semantic search did not return any matching content.',
        confidence: 0,
        sourceChunkIds: [],
      },
      currentNode: 'synthesize',
      nodeHistory: [...state.nodeHistory, 'synthesize'],
    };
  }

  try {
    const llm = getChatClient({ temperature: 0.7 });

    // Build context from retrieved chunks
    const context = state.retrievedChunks
      .map((chunk, idx) => `[Source ${idx + 1}] (${chunk.documentName}):\n${chunk.content}`)
      .join('\n\n---\n\n');

    const prompt = `You are an AI assistant helping users find information from enterprise documents.

User Question: ${state.query}

Retrieved Context:
${context}

Instructions:
1. Answer the question based ONLY on the provided context
2. If the context doesn't contain enough information, say so
3. Explain your reasoning briefly
4. Reference which sources support your answer (e.g., "According to Source 2...")
5. Provide a confidence score (0.0-1.0) for your answer

Return your response in this JSON format:
{
  "answer": "Your detailed answer here",
  "reasoning": "Brief explanation of how you arrived at this answer",
  "confidence": 0.85,
  "sourceChunkIds": ["id1", "id2"]
}`;

    const response = await llm.invoke(prompt);
    const content = response.content.toString();

    // Parse JSON from response
    let synthesis;
    try {
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        synthesis = {
          answer: parsed.answer || content,
          reasoning: parsed.reasoning || 'Based on retrieved documents',
          confidence: parsed.confidence || 0.7,
          sourceChunkIds: parsed.sourceChunkIds || state.retrievedChunks.map((c) => c.chunkId),
        };
      } else {
        // Fallback if JSON parsing fails
        synthesis = {
          answer: content,
          reasoning: 'Generated from retrieved context',
          confidence: 0.7,
          sourceChunkIds: state.retrievedChunks.map((c) => c.chunkId),
        };
      }
    } catch {
      synthesis = {
        answer: content,
        reasoning: 'Generated from retrieved context',
        confidence: 0.7,
        sourceChunkIds: state.retrievedChunks.map((c) => c.chunkId),
      };
    }

    // Log to audit
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_id, status, duration_ms) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'graph_execution', 'synthesize', state.queryId, 'completed', Date.now() - startTime);
    });

    return {
      synthesis,
      currentNode: 'synthesize',
      nodeHistory: [...state.nodeHistory, 'synthesize'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'synthesize', message: error.message, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Detect Conflicts Node: Check for contradictions (conditional)
 */
async function detectConflictsNode(state: QueryGraphState): Promise<Partial<QueryGraphState>> {
  const startTime = Date.now();

  // Check if we should run conflict detection
  const uniqueDocuments = new Set(state.retrievedChunks?.map((c) => c.documentId) || []);

  if (uniqueDocuments.size < 2 || !state.options?.includeConflictDetection) {
    return {
      conflictDetectionTriggered: false,
      currentNode: 'detect_conflicts',
      nodeHistory: [...state.nodeHistory, 'detect_conflicts_skipped'],
    };
  }

  try {
    // Simplified conflict detection (in production, call MCP detect_conflicts tool)
    const conflicts: Array<any> = [];

    // For hackathon: just flag if we have multiple sources
    if (uniqueDocuments.size > 1) {
      conflicts.push({
        chunk1Id: state.retrievedChunks![0].chunkId,
        chunk2Id: state.retrievedChunks![1].chunkId,
        conflictType: 'potential_inconsistency',
        severity: 'low',
        description: 'Multiple sources detected - manual review recommended',
        evidence: {
          statement1: state.retrievedChunks![0].content.substring(0, 200),
          statement2: state.retrievedChunks![1].content.substring(0, 200),
        },
      });
    }

    // Log to audit
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_id, status, duration_ms, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        uuidv4(),
        'graph_execution',
        'detect_conflicts',
        state.queryId,
        'completed',
        Date.now() - startTime,
        JSON.stringify({ conflictsFound: conflicts.length })
      );
    });

    return {
      conflicts,
      conflictDetectionTriggered: true,
      currentNode: 'detect_conflicts',
      nodeHistory: [...state.nodeHistory, 'detect_conflicts'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'detect_conflicts', message: error.message, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Recommend Node: Generate actionable recommendations
 */
async function recommendNode(state: QueryGraphState): Promise<Partial<QueryGraphState>> {
  const startTime = Date.now();

  try {
    const llm = getChatClient({ temperature: 0.8 });

    const hasConflicts = state.conflicts && state.conflicts.length > 0;
    const conflictContext = hasConflicts
      ? `\n\nNote: ${state.conflicts!.length} potential conflict(s) detected between sources.`
      : '';

    const prompt = `Based on the following analysis, provide 2-3 actionable recommendations for next steps.

Question: ${state.query}
Answer: ${state.synthesis?.answer || 'N/A'}
Sources Used: ${state.retrievalMetadata?.uniqueDocuments || 0} documents
${conflictContext}

Provide recommendations in JSON format:
[
  {
    "action": "Specific action to take",
    "rationale": "Why this action is recommended",
    "priority": "high|medium|low",
    "affectedDocuments": ["doc1", "doc2"]
  }
]`;

    const response = await llm.invoke(prompt);
    const content = response.content.toString();

    // Parse recommendations
    let recommendations: Array<any> = [];
    try {
      const jsonMatch = content.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        recommendations = JSON.parse(jsonMatch[0]);
      }
    } catch {
      // Fallback recommendations
      recommendations = [
        {
          action: 'Review the provided answer and sources',
          rationale: 'Verify the information aligns with your requirements',
          priority: 'medium',
          affectedDocuments: Array.from(new Set(state.retrievedChunks?.map((c) => c.documentId) || [])),
        },
      ];
    }

    // Log to audit
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_id, status, duration_ms) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'graph_execution', 'recommend', state.queryId, 'completed', Date.now() - startTime);
    });

    return {
      recommendations,
      currentNode: 'recommend',
      nodeHistory: [...state.nodeHistory, 'recommend'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'recommend', message: error.message, timestamp: new Date().toISOString() }],
      recommendations: [],
    };
  }
}

/**
 * Cite Node: Extract citations from answer
 */
async function citeNode(state: QueryGraphState): Promise<Partial<QueryGraphState>> {
  const startTime = Date.now();

  try {
    // Build citations from source chunks used in synthesis
    const citations = state.retrievedChunks?.slice(0, state.synthesis?.sourceChunkIds.length || 3).map((chunk) => ({
      claimText: chunk.content.substring(0, 150) + '...',
      sourceDocumentId: chunk.documentId,
      sourceDocumentName: chunk.documentName,
      chunkId: chunk.chunkId,
      pageNumber: chunk.metadata.pageNum,
      confidence: chunk.score,
    })) || [];

    // Log to audit
    withTransaction((db) => {
      db.prepare(
        'INSERT INTO audit_log (id, event_type, event_subtype, entity_id, status, duration_ms) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(uuidv4(), 'graph_execution', 'cite', state.queryId, 'completed', Date.now() - startTime);
    });

    return {
      citations,
      currentNode: 'cite',
      nodeHistory: [...state.nodeHistory, 'cite'],
    };
  } catch (error: any) {
    return {
      errors: [...state.errors, { node: 'cite', message: error.message, timestamp: new Date().toISOString() }],
    };
  }
}

/**
 * Execute query graph with streaming support
 */
export async function* executeQueryGraph(input: {
  query: string;
  userId?: string;
  options?: {
    maxSources?: number;
    includeConflictDetection?: boolean;
  };
}): AsyncGenerator<{ type: string; node?: string; data?: any; timestamp: string }> {
  const queryId = uuidv4();

  // Initialize state
  let state: QueryGraphState = {
    queryId,
    query: input.query,
    userId: input.userId,
    options: input.options,
    errors: [],
    startTime: Date.now(),
    currentNode: 'start',
    nodeHistory: [],
  };

  // Retrieve
  yield { type: 'node_start', node: 'retrieve', timestamp: new Date().toISOString() };
  const retrieveResult = await retrieveNode(state);
  state = { ...state, ...retrieveResult };
  yield { type: 'node_complete', node: 'retrieve', data: { resultsCount: state.retrievedChunks?.length || 0 }, timestamp: new Date().toISOString() };

  if (state.errors.length > 0) {
    yield { type: 'error', data: { errors: state.errors }, timestamp: new Date().toISOString() };
    return;
  }

  // Synthesize
  yield { type: 'node_start', node: 'synthesize', timestamp: new Date().toISOString() };
  const synthesizeResult = await synthesizeNode(state);
  state = { ...state, ...synthesizeResult };
  yield { type: 'node_complete', node: 'synthesize', timestamp: new Date().toISOString() };

  // Detect conflicts (conditional)
  if (state.options?.includeConflictDetection) {
    yield { type: 'node_start', node: 'detect_conflicts', timestamp: new Date().toISOString() };
    const conflictsResult = await detectConflictsNode(state);
    state = { ...state, ...conflictsResult };
    yield { type: 'node_complete', node: 'detect_conflicts', data: { conflictsFound: state.conflicts?.length || 0 }, timestamp: new Date().toISOString() };
  }

  // Recommend
  yield { type: 'node_start', node: 'recommend', timestamp: new Date().toISOString() };
  const recommendResult = await recommendNode(state);
  state = { ...state, ...recommendResult };
  yield { type: 'node_complete', node: 'recommend', timestamp: new Date().toISOString() };

  // Cite
  yield { type: 'node_start', node: 'cite', timestamp: new Date().toISOString() };
  const citeResult = await citeNode(state);
  state = { ...state, ...citeResult };
  yield { type: 'node_complete', node: 'cite', timestamp: new Date().toISOString() };

  // Build final answer
  const finalAnswer = {
    text: state.synthesis?.answer || 'No answer generated',
    citations: state.citations || [],
    recommendations: state.recommendations || [],
    conflicts: state.conflicts,
    metadata: {
      sourcesUsed: state.retrievalMetadata?.uniqueDocuments || 0,
      durationMs: Date.now() - state.startTime,
    },
  };

  state.finalAnswer = finalAnswer;

  yield { type: 'final_answer', data: finalAnswer, timestamp: new Date().toISOString() };
}
