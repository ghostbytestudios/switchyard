import { byokProviders, type ByokFactory } from '@switchyard/engine';
import { anthropicProvider } from './anthropic';
import { openaiProvider } from './openai';

export function registerByokProviders(target: Record<string, ByokFactory> = byokProviders): Record<string, ByokFactory> {
  target.anthropic = anthropicProvider;
  target.openai = openaiProvider;
  return target;
}
