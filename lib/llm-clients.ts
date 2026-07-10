import { ChatOpenAI } from '@langchain/openai';
import { OpenAIEmbeddings } from '@langchain/openai';

/**
 * LLM client configuration for enterprise gateway
 * Uses environment variables for all configuration
 */

// Validate required environment variables
function validateEnvVars() {
  const required = ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_MODEL', 'EMBEDDING_MODEL'];
  const missing = required.filter(key => !process.env[key]);

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}\n` +
      `Please set these in your .env.local file.`
    );
  }
}

/**
 * Get chat model client configured for enterprise gateway
 * Includes retry logic and streaming support
 */
export function getChatClient(options?: {
  temperature?: number;
  maxTokens?: number;
  streaming?: boolean;
}): ChatOpenAI {
  validateEnvVars();

  return new ChatOpenAI({
    modelName: process.env.OPENAI_MODEL!,
    openAIApiKey: process.env.OPENAI_API_KEY!,
    configuration: {
      baseURL: process.env.OPENAI_BASE_URL!,
    },
    temperature: options?.temperature ?? 0.7,
    maxTokens: options?.maxTokens ?? 4096,
    streaming: options?.streaming ?? false,
    maxRetries: 3, // Retry failed requests up to 3 times
    timeout: 30000, // 30 second timeout
  });
}

/**
 * Get embeddings client configured for enterprise gateway
 * Uses text-embedding-3-large for high-quality embeddings
 */
export function getEmbeddingsClient(): OpenAIEmbeddings {
  validateEnvVars();

  return new OpenAIEmbeddings({
    modelName: process.env.EMBEDDING_MODEL!,
    openAIApiKey: process.env.OPENAI_API_KEY!,
    configuration: {
      baseURL: process.env.OPENAI_BASE_URL!,
    },
    maxRetries: 3,
    timeout: 30000,
    // Batch embedding requests for efficiency
    batchSize: 512,
  });
}

/**
 * Get streaming chat client for real-time responses
 * Used in query graph for user-facing streaming
 */
export function getStreamingChatClient(temperature: number = 0.7): ChatOpenAI {
  return getChatClient({
    temperature,
    streaming: true,
  });
}

/**
 * Get high-temperature client for creative tasks
 * Used for recommendations and synthesis
 */
export function getCreativeChatClient(): ChatOpenAI {
  return getChatClient({
    temperature: 0.9,
    maxTokens: 2048,
  });
}

/**
 * Get low-temperature client for factual extraction
 * Used for entity extraction and conflict detection
 */
export function getFactualChatClient(): ChatOpenAI {
  return getChatClient({
    temperature: 0.1,
    maxTokens: 2048,
  });
}
