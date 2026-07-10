import { encode } from 'gpt-tokenizer';

/**
 * Semantic text chunking with overlap
 * Optimized for RAG retrieval with 800 token chunks and 200 token overlap
 */

export interface ChunkConfig {
  chunkSize: number;      // Target chunk size in tokens
  chunkOverlap: number;   // Overlap between chunks in tokens
  separators: string[];   // Separators to use for splitting (in priority order)
  minChunkSize: number;   // Minimum chunk size to avoid tiny chunks
}

export interface TextChunk {
  content: string;
  tokenCount: number;
  startChar: number;
  endChar: number;
  chunkIndex: number;
}

/**
 * Default chunking configuration
 * 800 tokens = ~600 words, 200 overlap = 25%
 */
export const DEFAULT_CHUNK_CONFIG: ChunkConfig = {
  chunkSize: 800,
  chunkOverlap: 200,
  separators: ['\n\n', '\n', '. ', ' '],
  minChunkSize: 100,
};

/**
 * Count tokens in text using GPT tokenizer
 */
export function countTokens(text: string): number {
  try {
    return encode(text).length;
  } catch (error) {
    // Fallback: rough estimate of 4 characters per token
    return Math.ceil(text.length / 4);
  }
}

/**
 * Split text into semantic chunks with overlap
 * Preserves document structure by splitting at natural boundaries
 */
export function chunkText(
  text: string,
  config: ChunkConfig = DEFAULT_CHUNK_CONFIG
): TextChunk[] {
  const chunks: TextChunk[] = [];

  // Early return for empty or very small text
  if (!text || text.trim().length === 0) {
    return chunks;
  }

  const textTokenCount = countTokens(text);

  // If text is smaller than chunk size, return as single chunk
  if (textTokenCount <= config.chunkSize) {
    return [{
      content: text,
      tokenCount: textTokenCount,
      startChar: 0,
      endChar: text.length,
      chunkIndex: 0,
    }];
  }

  // Split text into segments using separators
  const segments = splitBySeparators(text, config.separators);

  let currentChunk: string[] = [];
  let currentTokens = 0;
  let currentStartChar = 0;
  let chunkIndex = 0;

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    const segmentTokens = countTokens(segment);

    // If adding this segment would exceed chunk size, finalize current chunk
    if (currentTokens + segmentTokens > config.chunkSize && currentChunk.length > 0) {
      const chunkContent = currentChunk.join('');
      const chunkEndChar = currentStartChar + chunkContent.length;

      chunks.push({
        content: chunkContent,
        tokenCount: currentTokens,
        startChar: currentStartChar,
        endChar: chunkEndChar,
        chunkIndex: chunkIndex++,
      });

      // Handle overlap by keeping last few segments
      const overlapSegments = getOverlapSegments(
        currentChunk,
        config.chunkOverlap
      );

      currentChunk = overlapSegments;
      currentTokens = overlapSegments.reduce(
        (sum, seg) => sum + countTokens(seg),
        0
      );
      currentStartChar = chunkEndChar - overlapSegments.join('').length;
    }

    // Add current segment
    currentChunk.push(segment);
    currentTokens += segmentTokens;
  }

  // Add final chunk if it meets minimum size
  if (currentChunk.length > 0) {
    const chunkContent = currentChunk.join('');
    const finalTokenCount = countTokens(chunkContent);

    if (finalTokenCount >= config.minChunkSize) {
      chunks.push({
        content: chunkContent,
        tokenCount: finalTokenCount,
        startChar: currentStartChar,
        endChar: currentStartChar + chunkContent.length,
        chunkIndex: chunkIndex,
      });
    } else if (chunks.length > 0) {
      // Merge with last chunk if too small
      const lastChunk = chunks[chunks.length - 1];
      lastChunk.content += chunkContent;
      lastChunk.tokenCount = countTokens(lastChunk.content);
      lastChunk.endChar = lastChunk.startChar + lastChunk.content.length;
    } else {
      // Only chunk and it's small - include it anyway
      chunks.push({
        content: chunkContent,
        tokenCount: finalTokenCount,
        startChar: currentStartChar,
        endChar: currentStartChar + chunkContent.length,
        chunkIndex: chunkIndex,
      });
    }
  }

  return chunks;
}

/**
 * Split text by separators in priority order
 * Tries higher priority separators first, falls back to character splitting
 */
function splitBySeparators(text: string, separators: string[]): string[] {
  if (separators.length === 0) {
    // Fallback: split by character (should rarely happen)
    return text.split('');
  }

  const [currentSeparator, ...remainingSeparators] = separators;

  // Split by current separator
  const parts = text.split(currentSeparator);

  // If we only got one part, try next separator
  if (parts.length === 1 && remainingSeparators.length > 0) {
    return splitBySeparators(text, remainingSeparators);
  }

  // Add separator back to parts (except last one)
  const segments: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i < parts.length - 1) {
      segments.push(parts[i] + currentSeparator);
    } else {
      segments.push(parts[i]);
    }
  }

  return segments.filter(s => s.length > 0);
}

/**
 * Get segments for overlap from the end of current chunk
 * Returns segments that sum to approximately the overlap token count
 */
function getOverlapSegments(segments: string[], overlapTokens: number): string[] {
  if (segments.length === 0 || overlapTokens === 0) {
    return [];
  }

  const overlapSegments: string[] = [];
  let tokenSum = 0;

  // Work backwards from the end
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i];
    const segmentTokens = countTokens(segment);

    if (tokenSum + segmentTokens > overlapTokens) {
      break;
    }

    overlapSegments.unshift(segment);
    tokenSum += segmentTokens;
  }

  return overlapSegments;
}

/**
 * Extract metadata from chunk position and content
 * Can be extended to detect sections, headers, etc.
 */
export function extractChunkMetadata(
  chunk: TextChunk,
  fullText: string
): Record<string, any> {
  const metadata: Record<string, any> = {
    chunkIndex: chunk.chunkIndex,
    tokenCount: chunk.tokenCount,
    characterStart: chunk.startChar,
    characterEnd: chunk.endChar,
  };

  // Detect if chunk starts with a header (simple heuristic)
  const firstLine = chunk.content.split('\n')[0].trim();
  if (firstLine.length < 100 && firstLine.length > 0) {
    // Check if it looks like a header (short, possibly title case)
    const isLikelyHeader = /^[A-Z]/.test(firstLine) &&
                          firstLine.split(' ').length < 10;
    if (isLikelyHeader) {
      metadata.sectionTitle = firstLine;
    }
  }

  return metadata;
}

/**
 * Deduplicate chunks with identical or very similar content
 * Useful when documents have repeated sections
 */
export function deduplicateChunks(chunks: TextChunk[]): TextChunk[] {
  const seen = new Set<string>();
  const deduplicated: TextChunk[] = [];

  for (const chunk of chunks) {
    // Normalize content for comparison (lowercase, trim whitespace)
    const normalized = chunk.content.toLowerCase().replace(/\s+/g, ' ').trim();

    if (!seen.has(normalized)) {
      seen.add(normalized);
      deduplicated.push(chunk);
    }
  }

  return deduplicated;
}
