import { anthropic } from '@ai-sdk/anthropic';

// Para adicionar outro LLM: npm install @ai-sdk/openai (por exemplo) e uma linha aqui.
export const models = {
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', model: anthropic('claude-haiku-5-5') },
};
