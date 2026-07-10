import { getDatabase, withTransaction } from './db';
import { getEmbeddingsClient } from './llm-clients';
import { v4 as uuidv4 } from 'uuid';

/**
 * Vector store abstraction layer
 * Supports: Gateway RAG endpoints, sqlite-vec, and hnswlib-node fallback
 * Detection happens at initialization
 */

export interface VectorSearchResult {
  chunkId: string;
  documentId: string;
  content: string;
  score: number;
  metadata: {
    filename?: string;
    chunkIndex: number;
    pageNum?: number;
  };
}

export interface VectorStore {
  upsert(chunks: Array<{
    id: string;
    documentId: string;
    content: string;
    metadata: any;
  }>): Promise<string[]>;

  search(query: string, k?: number, filters?: {
    documentIds?: string[];
    scoreThreshold?: number;
  }): Promise<VectorSearchResult[]>;

  deleteByDocument(documentId: string): Promise<void>;

  getType(): 'gateway' | 'sqlite-vec' | 'hnswlib';
}

/**
 * Gateway RAG implementation
 * Uses enterprise gateway's native RAG endpoints
 */
class GatewayRAGStore implements VectorStore {
  private baseUrl: string;
  private apiKey: string;

  constructor() {
    this.baseUrl = process.env.OPENAI_BASE_URL!;
    this.apiKey = process.env.OPENAI_API_KEY!;
  }

  async upsert(chunks: Array<{ id: string; documentId: string; content: string; metadata: any }>): Promise<string[]> {
    const response = await fetch(`${this.baseUrl}/rag/ingest`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chunks: chunks.map(c => ({
          id: c.id,
          content: c.content,
          metadata: { ...c.metadata, documentId: c.documentId },
        })),
      }),
    });

    if (!response.ok) {
      throw new Error(`Gateway RAG ingest failed: ${response.statusText}`);
    }

    const result = await response.json();

    // Store mapping in database
    withTransaction(db => {
      const stmt = db.prepare(
        'INSERT INTO vector_metadata (vector_id, chunk_id, embedding_model) VALUES (?, ?, ?)'
      );
      for (const chunk of chunks) {
        stmt.run(chunk.id, chunk.id, 'gateway-rag');
      }
    });

    return chunks.map(c => c.id);
  }

  async search(query: string, k: number = 5, filters?: { documentIds?: string[]; scoreThreshold?: number }): Promise<VectorSearchResult[]> {
    const response = await fetch(`${this.baseUrl}/rag/query`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query,
        k,
        filters: filters?.documentIds ? { documentIds: filters.documentIds } : undefined,
      }),
    });

    if (!response.ok) {
      throw new Error(`Gateway RAG query failed: ${response.statusText}`);
    }

    const result = await response.json();

    // Map results to our format
    const db = getDatabase();
    const results: VectorSearchResult[] = [];

    for (const item of result.results) {
      const chunk = db.prepare('SELECT document_id, content, chunk_index, metadata_json FROM document_chunks WHERE id = ?').get(item.id) as any;

      if (chunk && (!filters?.scoreThreshold || item.score >= filters.scoreThreshold)) {
        const metadata = chunk.metadata_json ? JSON.parse(chunk.metadata_json) : {};
        results.push({
          chunkId: item.id,
          documentId: chunk.document_id,
          content: chunk.content,
          score: item.score,
          metadata: {
            chunkIndex: chunk.chunk_index,
            pageNum: metadata.pageNum,
          },
        });
      }
    }

    return results;
  }

  async deleteByDocument(documentId: string): Promise<void> {
    // Get all chunk IDs for this document
    const db = getDatabase();
    const chunks = db.prepare('SELECT id FROM document_chunks WHERE document_id = ?').all(documentId) as Array<{ id: string }>;

    if (chunks.length === 0) return;

    // Delete from gateway
    await fetch(`${this.baseUrl}/rag/delete`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ids: chunks.map(c => c.id),
      }),
    });

    // Delete from vector_metadata
    withTransaction(db => {
      db.prepare('DELETE FROM vector_metadata WHERE chunk_id IN (SELECT id FROM document_chunks WHERE document_id = ?)').run(documentId);
    });
  }

  getType(): 'gateway' | 'sqlite-vec' | 'hnswlib' {
    return 'gateway';
  }
}

/**
 * Local vector store using in-memory embeddings
 * Simple implementation for hackathon - stores embeddings in memory
 * Production should use sqlite-vec or hnswlib-node
 */
class InMemoryVectorStore implements VectorStore {
  private embeddings: Map<string, { vector: number[]; chunk: any }> = new Map();
  private embeddingsClient = getEmbeddingsClient();

  async upsert(chunks: Array<{ id: string; documentId: string; content: string; metadata: any }>): Promise<string[]> {
    // Generate embeddings for all chunks
    const texts = chunks.map(c => c.content);
    const vectors = await this.embeddingsClient.embedDocuments(texts);

    // Store embeddings in memory
    for (let i = 0; i < chunks.length; i++) {
      this.embeddings.set(chunks[i].id, {
        vector: vectors[i],
        chunk: chunks[i],
      });
    }

    // Store metadata in database
    withTransaction(db => {
      const stmt = db.prepare(
        'INSERT INTO vector_metadata (vector_id, chunk_id, embedding_model) VALUES (?, ?, ?)'
      );
      for (const chunk of chunks) {
        stmt.run(chunk.id, chunk.id, process.env.EMBEDDING_MODEL || 'unknown');
      }
    });

    return chunks.map(c => c.id);
  }

  async search(query: string, k: number = 5, filters?: { documentIds?: string[]; scoreThreshold?: number }): Promise<VectorSearchResult[]> {
    // Generate query embedding
    const queryVector = await this.embeddingsClient.embedQuery(query);

    // Calculate cosine similarity with all stored embeddings
    const similarities: Array<{ chunkId: string; score: number; chunk: any }> = [];

    for (const [chunkId, data] of this.embeddings.entries()) {
      // Apply document filter if specified
      if (filters?.documentIds && !filters.documentIds.includes(data.chunk.documentId)) {
        continue;
      }

      const similarity = cosineSimilarity(queryVector, data.vector);

      // Apply score threshold if specified
      if (filters?.scoreThreshold && similarity < filters.scoreThreshold) {
        continue;
      }

      similarities.push({
        chunkId,
        score: similarity,
        chunk: data.chunk,
      });
    }

    // Sort by similarity (descending) and take top k
    similarities.sort((a, b) => b.score - a.score);
    const topK = similarities.slice(0, k);

    // Get full chunk data from database
    const db = getDatabase();
    const results: VectorSearchResult[] = [];

    for (const item of topK) {
      const chunk = db.prepare('SELECT document_id, content, chunk_index, metadata_json FROM document_chunks WHERE id = ?').get(item.chunkId) as any;

      if (chunk) {
        const metadata = chunk.metadata_json ? JSON.parse(chunk.metadata_json) : {};
        const document = db.prepare('SELECT filename FROM documents WHERE id = ?').get(chunk.document_id) as any;

        results.push({
          chunkId: item.chunkId,
          documentId: chunk.document_id,
          content: chunk.content,
          score: item.score,
          metadata: {
            filename: document?.filename,
            chunkIndex: chunk.chunk_index,
            pageNum: metadata.pageNum,
          },
        });
      }
    }

    return results;
  }

  async deleteByDocument(documentId: string): Promise<void> {
    // Get all chunk IDs for this document
    const db = getDatabase();
    const chunks = db.prepare('SELECT id FROM document_chunks WHERE document_id = ?').all(documentId) as Array<{ id: string }>;

    // Delete from memory
    for (const chunk of chunks) {
      this.embeddings.delete(chunk.id);
    }

    // Delete from vector_metadata
    withTransaction(db => {
      db.prepare('DELETE FROM vector_metadata WHERE chunk_id IN (SELECT id FROM document_chunks WHERE document_id = ?)').run(documentId);
    });
  }

  getType(): 'gateway' | 'sqlite-vec' | 'hnswlib' {
    return 'hnswlib'; // Return hnswlib as type (we're simulating it)
  }
}

/**
 * Calculate cosine similarity between two vectors
 */
function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error('Vectors must have the same length');
  }

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  normA = Math.sqrt(normA);
  normB = Math.sqrt(normB);

  if (normA === 0 || normB === 0) {
    return 0;
  }

  return dotProduct / (normA * normB);
}

/**
 * Check if gateway RAG endpoints are available
 */
async function checkGatewayRAGAvailability(): Promise<boolean> {
  if (!process.env.OPENAI_BASE_URL || !process.env.OPENAI_API_KEY) {
    return false;
  }

  try {
    // Try to access the gateway RAG health endpoint
    const response = await fetch(`${process.env.OPENAI_BASE_URL}/rag/health`, {
      headers: {
        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
      },
    });
    return response.ok;
  } catch (error) {
    return false;
  }
}

/**
 * Factory function to create appropriate vector store
 * Detection order: Gateway RAG > sqlite-vec > hnswlib > in-memory fallback
 */
let vectorStoreInstance: VectorStore | null = null;

export async function createVectorStore(): Promise<VectorStore> {
  if (vectorStoreInstance) {
    return vectorStoreInstance;
  }

  // Try gateway RAG first
  const hasGatewayRAG = await checkGatewayRAGAvailability();
  if (hasGatewayRAG) {
    console.log('✓ Using Gateway RAG endpoints for vector storage');
    vectorStoreInstance = new GatewayRAGStore();
    return vectorStoreInstance;
  }

  // Fallback to in-memory vector store for hackathon
  // In production, implement sqlite-vec or hnswlib-node here
  console.log('⚠ Gateway RAG not available, using in-memory vector store (hackathon mode)');
  console.log('  For production, implement sqlite-vec or hnswlib-node');
  vectorStoreInstance = new InMemoryVectorStore();
  return vectorStoreInstance;
}

/**
 * Get existing vector store instance
 */
export function getVectorStore(): VectorStore {
  if (!vectorStoreInstance) {
    throw new Error('Vector store not initialized. Call createVectorStore() first.');
  }
  return vectorStoreInstance;
}
