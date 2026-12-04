export type ModelProviderKind = 'anthropic' | 'openai' | 'gemini';

export type ModelProviderInfo = {
  id: string;
  name: string;
  kind: ModelProviderKind;
  baseUrl?: string;
  defaultModel?: string;
  modelHint: string;
  local?: boolean;
};

export const modelProviders: ModelProviderInfo[] = [
  { id: 'anthropic', name: 'Anthropic', kind: 'anthropic', defaultModel: 'claude-sonnet-5-5', modelHint: 'claude-sonnet-5-5' },
  { id: 'openai', name: 'OpenAI', kind: 'openai', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o', modelHint: 'gpt-4o' },
  { id: 'gemini', name: 'Google Gemini', kind: 'gemini', modelHint: 'gemini-3.8-flash' },
  { id: 'openrouter', name: 'OpenRouter', kind: 'openai', baseUrl: 'https://openrouter.ai/api/v1', modelHint: 'anthropic/claude-sonnet-5-5' },
  { id: 'groq', name: 'Groq', kind: 'openai', baseUrl: 'https://api.groq.com/openai/v1', modelHint: 'llama-3.3-70b-versatile' },
  { id: 'mistral', name: 'Mistral', kind: 'openai', baseUrl: 'https://api.mistral.ai/v1', modelHint: 'mistral-large-latest' },
  { id: 'together', name: 'Together AI', kind: 'openai', baseUrl: 'https://api.together.xyz/v1', modelHint: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  { id: 'deepseek', name: 'DeepSeek', kind: 'openai', baseUrl: 'https://api.deepseek.com/v1', modelHint: 'deepseek-chat' },
  { id: 'xai', name: 'xAI', kind: 'openai', baseUrl: 'https://api.x.ai/v1', modelHint: 'grok-4' },
  { id: 'ollama', name: 'Ollama', kind: 'openai', baseUrl: 'http://localhost:11434/v1', modelHint: 'llama3.3', local: true },
  { id: 'custom', name: 'Custom (OpenAI-compatible)', kind: 'openai', modelHint: 'model-name', local: true },
];

export function modelProvider(id: string): ModelProviderInfo | undefined {
  return modelProviders.find((p) => p.id === id);
}
