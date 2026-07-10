'use client';

import { useState } from 'react';

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<'upload' | 'chat' | 'documents'>('upload');

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="border-b">
        <div className="container mx-auto px-4 py-4">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-2xl font-bold">ExtractionAI</h1>
              <p className="text-sm text-muted-foreground">
                Enterprise Knowledge Discovery & Decision Assistant
              </p>
            </div>
            <div className="flex items-center gap-4">
              <span className="text-sm text-muted-foreground">
                AI-powered document analysis
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="container mx-auto px-4 py-8">
        {/* Tab Navigation */}
        <div className="flex gap-4 mb-8 border-b">
          <button
            onClick={() => setActiveTab('upload')}
            className={`px-4 py-2 font-medium transition-colors ${
              activeTab === 'upload'
                ? 'border-b-2 border-primary text-primary'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Upload Documents
          </button>
          <button
            onClick={() => setActiveTab('documents')}
            className={`px-4 py-2 font-medium transition-colors ${
              activeTab === 'documents'
                ? 'border-b-2 border-primary text-primary'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            My Documents
          </button>
          <button
            onClick={() => setActiveTab('chat')}
            className={`px-4 py-2 font-medium transition-colors ${
              activeTab === 'chat'
                ? 'border-b-2 border-primary text-primary'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Ask Questions
          </button>
        </div>

        {/* Tab Content */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {activeTab === 'upload' && (
            <div className="lg:col-span-3">
              <div className="border-2 border-dashed rounded-lg p-12 text-center">
                <div className="space-y-4">
                  <div className="text-6xl">📄</div>
                  <div>
                    <h3 className="text-xl font-semibold mb-2">Upload Documents</h3>
                    <p className="text-muted-foreground mb-4">
                      Drag and drop files here, or click to browse
                    </p>
                    <p className="text-sm text-muted-foreground">
                      Supports PDF, DOCX, XLSX, TXT, MD (max 50MB)
                    </p>
                  </div>
                  <input
                    type="file"
                    multiple
                    accept=".pdf,.docx,.doc,.xlsx,.xls,.txt,.md"
                    className="hidden"
                    id="file-upload"
                  />
                  <label
                    htmlFor="file-upload"
                    className="inline-block px-6 py-3 bg-primary text-primary-foreground rounded-lg cursor-pointer hover:bg-primary/90 transition-colors"
                  >
                    Select Files
                  </label>
                </div>
              </div>

              <div className="mt-8 p-6 bg-muted rounded-lg">
                <h4 className="font-semibold mb-4">How it works:</h4>
                <ol className="space-y-2 text-sm text-muted-foreground">
                  <li>1. Upload your documents (policies, reports, notes, presentations)</li>
                  <li>2. AI automatically extracts content, creates embeddings, and indexes knowledge</li>
                  <li>3. Ask natural language questions to discover insights</li>
                  <li>4. Get cited answers with conflict detection and recommendations</li>
                  <li>5. Generate executive summaries across all documents</li>
                </ol>
              </div>
            </div>
          )}

          {activeTab === 'documents' && (
            <div className="lg:col-span-3">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xl font-semibold">Your Documents</h3>
                  <div className="text-sm text-muted-foreground">
                    0 documents indexed
                  </div>
                </div>

                <div className="border rounded-lg p-8 text-center text-muted-foreground">
                  <p>No documents yet. Upload some documents to get started!</p>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'chat' && (
            <>
              <div className="lg:col-span-2 space-y-4">
                <div className="border rounded-lg p-4 min-h-[400px] flex items-center justify-center text-muted-foreground">
                  <p>Upload documents first to start asking questions</p>
                </div>

                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Ask a question about your documents..."
                    className="flex-1 px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary"
                    disabled
                  />
                  <button
                    className="px-6 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50"
                    disabled
                  >
                    Send
                  </button>
                </div>
              </div>

              <div className="space-y-4">
                <h3 className="font-semibold">Features</h3>
                <div className="space-y-3 text-sm">
                  <div className="p-3 bg-muted rounded-lg">
                    <div className="font-medium mb-1">🔍 Semantic Search</div>
                    <p className="text-muted-foreground">
                      Find relevant information across all documents
                    </p>
                  </div>
                  <div className="p-3 bg-muted rounded-lg">
                    <div className="font-medium mb-1">📚 Source Citations</div>
                    <p className="text-muted-foreground">
                      Every claim backed by exact source documents
                    </p>
                  </div>
                  <div className="p-3 bg-muted rounded-lg">
                    <div className="font-medium mb-1">⚠️ Conflict Detection</div>
                    <p className="text-muted-foreground">
                      Identifies contradictory statements across documents
                    </p>
                  </div>
                  <div className="p-3 bg-muted rounded-lg">
                    <div className="font-medium mb-1">💡 Recommendations</div>
                    <p className="text-muted-foreground">
                      AI-generated next steps and action items
                    </p>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
