import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

const litellm = createOpenAICompatible({
  name: 'litellm',
  baseURL: process.env.LITELLM_BASE_URL,
  apiKey: process.env.LITELLM_API_KEY,
});

// O primeiro é o padrão da tela. Para adicionar outro modelo do LiteLLM, basta uma linha aqui.
export const models = {
  'claude-local-qwen3.8-128b': { name: 'Qwen 3.8 128B', model: litellm.chatModel('claude-local-qwen3.8-128b') },
  'claude-local-qwen3.6-35b': { name: 'Qwen 3.6 35B', model: litellm.chatModel('claude-local-qwen3.6-35b') },
};
