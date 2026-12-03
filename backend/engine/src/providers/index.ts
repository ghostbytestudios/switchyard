import type { ModelProvider } from '@switchyard/shared';

export { createSimulatedProvider, type SimulatedOptions } from './simulated';

export type ByokFactory = (apiKey: string, model: string) => ModelProvider;

export const byokProviders: Record<string, ByokFactory> = {};

export class ProviderNotConfiguredError extends Error {
  constructor(provider: string) {
    super(`No adapter for provider "${provider}" yet. Use the simulated model, or add an adapter in backend/engine/src/providers.`);
    this.name = 'ProviderNotConfiguredError';
  }
}
