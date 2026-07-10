import Database from 'better-sqlite3';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * SQLite database singleton with WAL mode and migrations
 * Provides ACID transactions and concurrent read access
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Database file path
const DB_PATH = path.join(process.cwd(), 'data', 'extraction-ai.db');

// Singleton database instance
let db: Database.Database | null = null;

/**
 * Get or create the database instance
 */
export function getDatabase(): Database.Database {
  if (db) return db;

  // Ensure data directory exists
  const fs = require('fs');
  const dataDir = path.dirname(DB_PATH);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  // Create database instance
  db = new Database(DB_PATH);

  // Configure database for optimal performance and safety
  db.pragma('journal_mode = WAL'); // Write-Ahead Logging for concurrent reads
  db.pragma('synchronous = NORMAL'); // Balance between safety and speed
  db.pragma('foreign_keys = ON'); // Enforce foreign key constraints
  db.pragma('temp_store = MEMORY'); // Store temp tables in memory

  // Run migrations
  runMigrations(db);

  return db;
}

/**
 * Database schema migrations
 */
function runMigrations(database: Database.Database) {
  // Check if migrations table exists
  const migrationsTableExists = database
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='migrations'"
    )
    .get();

  if (!migrationsTableExists) {
    database.exec(`
      CREATE TABLE migrations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        applied_at INTEGER NOT NULL DEFAULT (unixepoch())
      );
    `);
  }

  // Migration 001: Initial schema
  applyMigration(database, '001_initial_schema', `
    -- Documents table
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      mimetype TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      upload_date INTEGER NOT NULL,
      uploader_id TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      error_message TEXT,
      full_text TEXT,
      metadata_json TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE INDEX IF NOT EXISTS idx_documents_status ON documents(status);
    CREATE INDEX IF NOT EXISTS idx_documents_upload_date ON documents(upload_date DESC);

    -- Document chunks table
    CREATE TABLE IF NOT EXISTS document_chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      content TEXT NOT NULL,
      token_count INTEGER NOT NULL,
      start_char INTEGER NOT NULL,
      end_char INTEGER NOT NULL,
      metadata_json TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chunks_document ON document_chunks(document_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_chunks_document_index ON document_chunks(document_id, chunk_index);

    -- Vector metadata table (maps to vector store)
    CREATE TABLE IF NOT EXISTS vector_metadata (
      vector_id TEXT PRIMARY KEY,
      chunk_id TEXT NOT NULL,
      embedding_model TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (chunk_id) REFERENCES document_chunks(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_vector_chunk ON vector_metadata(chunk_id);

    -- Entities table
    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_value TEXT NOT NULL,
      confidence REAL NOT NULL,
      context_text TEXT,
      mentions_count INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_entities_document ON entities(document_id);
    CREATE INDEX IF NOT EXISTS idx_entities_type_value ON entities(entity_type, entity_value);

    -- Entity relationships table
    CREATE TABLE IF NOT EXISTS entity_relationships (
      id TEXT PRIMARY KEY,
      entity_id_1 TEXT NOT NULL,
      entity_id_2 TEXT NOT NULL,
      relationship_type TEXT NOT NULL,
      confidence REAL NOT NULL,
      evidence_text TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (entity_id_1) REFERENCES entities(id) ON DELETE CASCADE,
      FOREIGN KEY (entity_id_2) REFERENCES entities(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_relationships_entity1 ON entity_relationships(entity_id_1);
    CREATE INDEX IF NOT EXISTS idx_relationships_entity2 ON entity_relationships(entity_id_2);

    -- Conflicts table
    CREATE TABLE IF NOT EXISTS conflicts (
      id TEXT PRIMARY KEY,
      chunk_id_1 TEXT NOT NULL,
      chunk_id_2 TEXT NOT NULL,
      conflict_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      description TEXT NOT NULL,
      resolution_status TEXT DEFAULT 'unresolved',
      metadata_json TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      FOREIGN KEY (chunk_id_1) REFERENCES document_chunks(id) ON DELETE CASCADE,
      FOREIGN KEY (chunk_id_2) REFERENCES document_chunks(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_conflicts_status ON conflicts(resolution_status);
    CREATE INDEX IF NOT EXISTS idx_conflicts_severity ON conflicts(severity);

    -- Audit log table
    CREATE TABLE IF NOT EXISTS audit_log (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      event_subtype TEXT,
      entity_type TEXT,
      entity_id TEXT,
      user_id TEXT,
      status TEXT NOT NULL,
      duration_ms INTEGER,
      metadata_json TEXT,
      error_message TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_log(event_type);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_log(created_at DESC);

    -- Query cache table
    CREATE TABLE IF NOT EXISTS query_cache (
      id TEXT PRIMARY KEY,
      query_hash TEXT NOT NULL UNIQUE,
      query_text TEXT NOT NULL,
      response_json TEXT NOT NULL,
      document_ids_json TEXT NOT NULL,
      hit_count INTEGER NOT NULL DEFAULT 1,
      last_hit_at INTEGER NOT NULL DEFAULT (unixepoch()),
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE INDEX IF NOT EXISTS idx_cache_expires ON query_cache(expires_at);
    CREATE INDEX IF NOT EXISTS idx_cache_hits ON query_cache(hit_count DESC);
  `);
}

/**
 * Apply a migration if not already applied
 */
function applyMigration(database: Database.Database, name: string, sql: string) {
  const applied = database
    .prepare('SELECT name FROM migrations WHERE name = ?')
    .get(name);

  if (!applied) {
    database.exec(sql);
    database.prepare('INSERT INTO migrations (name) VALUES (?)').run(name);
    console.log(`✓ Applied migration: ${name}`);
  }
}

/**
 * Execute a function within a transaction
 * Automatically rolls back on error
 */
export function withTransaction<T>(fn: (db: Database.Database) => T): T {
  const database = getDatabase();
  const transaction = database.transaction(fn);
  return transaction(database);
}

/**
 * Execute a read-only function (no transaction needed)
 */
export function withReadTransaction<T>(fn: (db: Database.Database) => T): T {
  const database = getDatabase();
  return fn(database);
}

/**
 * Close the database connection
 * Should only be called on application shutdown
 */
export function closeDatabase() {
  if (db) {
    db.close();
    db = null;
  }
}

/**
 * Type-safe helper to get all documents
 */
export interface Document {
  id: string;
  filename: string;
  mimetype: string;
  size_bytes: number;
  upload_date: number;
  uploader_id?: string;
  status: 'pending' | 'processing' | 'indexed' | 'failed';
  error_message?: string;
  full_text?: string;
  metadata_json?: string;
  created_at: number;
  updated_at: number;
}

export interface DocumentChunk {
  id: string;
  document_id: string;
  chunk_index: number;
  content: string;
  token_count: number;
  start_char: number;
  end_char: number;
  metadata_json?: string;
  created_at: number;
}

export interface Entity {
  id: string;
  document_id: string;
  entity_type: string;
  entity_value: string;
  confidence: number;
  context_text?: string;
  mentions_count: number;
  created_at: number;
}

export interface Conflict {
  id: string;
  chunk_id_1: string;
  chunk_id_2: string;
  conflict_type: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  resolution_status: 'unresolved' | 'reviewed' | 'resolved';
  metadata_json?: string;
  created_at: number;
}

export interface AuditLogEntry {
  id: string;
  event_type: string;
  event_subtype?: string;
  entity_type?: string;
  entity_id?: string;
  user_id?: string;
  status: 'started' | 'completed' | 'failed';
  duration_ms?: number;
  metadata_json?: string;
  error_message?: string;
  created_at: number;
}
