export const DEFAULT_MODELS = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-4o' } as const;

export function pickModel(model: string, fallback: string): string {
  const trimmed = model.trim();
  return trimmed.length > 0 && trimmed !== 'default' ? trimmed : fallback;
}
