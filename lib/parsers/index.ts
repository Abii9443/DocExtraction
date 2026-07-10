import pdfParse from 'pdf-parse';
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';

/**
 * Unified document parser interface
 * Supports PDF, DOCX, XLSX, TXT, and MD files
 */

export interface ParsedDocument {
  text: string;
  metadata: {
    pageCount?: number;
    author?: string;
    title?: string;
    createdDate?: string;
    [key: string]: any;
  };
}

export interface ParserError {
  success: false;
  error: string;
  mimetype: string;
}

export type ParseResult = ParsedDocument | ParserError;

/**
 * Parse PDF document using pdf-parse
 */
async function parsePDF(buffer: Buffer): Promise<ParsedDocument> {
  try {
    const data = await pdfParse(buffer);

    return {
      text: data.text,
      metadata: {
        pageCount: data.numpages,
        title: data.info?.Title,
        author: data.info?.Author,
        createdDate: data.info?.CreationDate,
        producer: data.info?.Producer,
        version: data.version,
      },
    };
  } catch (error: any) {
    throw new Error(`Failed to parse PDF: ${error.message}`);
  }
}

/**
 * Parse DOCX document using mammoth
 */
async function parseDOCX(buffer: Buffer): Promise<ParsedDocument> {
  try {
    const result = await mammoth.extractRawText({ buffer });

    // mammoth provides warnings but not document metadata
    // We can extract basic metadata if needed
    return {
      text: result.value,
      metadata: {
        warnings: result.messages.filter(m => m.type === 'warning').map(m => m.message),
      },
    };
  } catch (error: any) {
    throw new Error(`Failed to parse DOCX: ${error.message}`);
  }
}

/**
 * Parse XLSX/XLS spreadsheet using xlsx
 * Converts all sheets to text format
 */
function parseXLSX(buffer: Buffer): ParsedDocument {
  try {
    const workbook = XLSX.read(buffer, { type: 'buffer' });

    const sheets: string[] = [];
    let totalRows = 0;
    let totalCols = 0;

    // Convert each sheet to text
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const sheetData = XLSX.utils.sheet_to_txt(sheet, { blankrows: false });

      if (sheetData.trim()) {
        sheets.push(`\n## Sheet: ${sheetName}\n\n${sheetData}`);
      }

      // Get sheet dimensions
      const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
      totalRows += range.e.r - range.s.r + 1;
      totalCols = Math.max(totalCols, range.e.c - range.s.c + 1);
    }

    const text = sheets.join('\n\n');

    return {
      text,
      metadata: {
        sheetCount: workbook.SheetNames.length,
        sheetNames: workbook.SheetNames,
        totalRows,
        totalColumns: totalCols,
      },
    };
  } catch (error: any) {
    throw new Error(`Failed to parse XLSX: ${error.message}`);
  }
}

/**
 * Parse plain text file (TXT, MD, etc.)
 */
function parseText(buffer: Buffer): ParsedDocument {
  try {
    const text = buffer.toString('utf-8');

    // Detect if it's markdown by checking for common markdown syntax
    const isMarkdown = /^#{1,6}\s/.test(text) ||
                      /\[.*\]\(.*\)/.test(text) ||
                      /\*\*.*\*\*/.test(text);

    return {
      text,
      metadata: {
        format: isMarkdown ? 'markdown' : 'plain-text',
        encoding: 'utf-8',
        length: text.length,
      },
    };
  } catch (error: any) {
    throw new Error(`Failed to parse text file: ${error.message}`);
  }
}

/**
 * Main parser function - routes to appropriate parser based on mimetype
 */
export async function parseDocument(
  buffer: Buffer,
  mimetype: string,
  filename: string
): Promise<ParseResult> {
  try {
    // Normalize mimetype
    const normalizedMimetype = mimetype.toLowerCase();

    // Route to appropriate parser
    if (normalizedMimetype === 'application/pdf' || filename.endsWith('.pdf')) {
      return await parsePDF(buffer);
    }

    if (
      normalizedMimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      normalizedMimetype === 'application/msword' ||
      filename.endsWith('.docx') ||
      filename.endsWith('.doc')
    ) {
      return await parseDOCX(buffer);
    }

    if (
      normalizedMimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      normalizedMimetype === 'application/vnd.ms-excel' ||
      filename.endsWith('.xlsx') ||
      filename.endsWith('.xls')
    ) {
      return parseXLSX(buffer);
    }

    if (
      normalizedMimetype.startsWith('text/') ||
      filename.endsWith('.txt') ||
      filename.endsWith('.md') ||
      filename.endsWith('.markdown')
    ) {
      return parseText(buffer);
    }

    // Unsupported file type
    return {
      success: false,
      error: `Unsupported file type: ${mimetype}. Supported types: PDF, DOCX, XLSX, TXT, MD`,
      mimetype,
    };
  } catch (error: any) {
    return {
      success: false,
      error: error.message,
      mimetype,
    };
  }
}

/**
 * Validate file mimetype and size before parsing
 */
export function validateFile(
  mimetype: string,
  size: number,
  filename: string
): { valid: boolean; error?: string } {
  // Check file size (max 50MB)
  const MAX_SIZE = 50 * 1024 * 1024;
  if (size > MAX_SIZE) {
    return {
      valid: false,
      error: `File too large: ${(size / 1024 / 1024).toFixed(2)}MB (max 50MB)`,
    };
  }

  // Check if mimetype is supported
  const supportedMimetypes = [
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'text/plain',
    'text/markdown',
  ];

  const supportedExtensions = ['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.txt', '.md', '.markdown'];

  const normalizedMimetype = mimetype.toLowerCase();
  const hasValidMimetype = supportedMimetypes.some(m => normalizedMimetype.includes(m));
  const hasValidExtension = supportedExtensions.some(ext => filename.toLowerCase().endsWith(ext));

  if (!hasValidMimetype && !hasValidExtension) {
    return {
      valid: false,
      error: `Unsupported file type: ${mimetype}. Supported: PDF, DOCX, XLSX, TXT, MD`,
    };
  }

  return { valid: true };
}

/**
 * Extract basic file information without parsing full content
 * Useful for previews and validation
 */
export function getFileInfo(buffer: Buffer, mimetype: string, filename: string): {
  size: number;
  type: string;
  extension: string;
  encoding?: string;
} {
  const extension = filename.split('.').pop()?.toLowerCase() || '';

  return {
    size: buffer.length,
    type: mimetype,
    extension,
    encoding: mimetype.startsWith('text/') ? 'utf-8' : 'binary',
  };
}
