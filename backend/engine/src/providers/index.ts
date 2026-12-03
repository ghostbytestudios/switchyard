import type { ModelProvider } from '@switchyard/shared';

export { createSimulatedProvider, type SimulatedOptions } from './simulated';

/**
 * Bring-your-own-key providers plug in here. The worker decrypts a tenant's
 * key (backend/keyvault) and passes it to one of these factories; the key
 * never leaves the worker process.
 *
 * Each adapter translates its vendor's streaming and tool-call format into
 * the StreamEvent shape in shared/src/provider.ts. Not implemented yet: the
 * simulated provider covers the demo, and the interface is the contract.
 */
export type ByokFactory = (apiKey: string, model: string) => ModelProvider;

export const byokProviders: Record<string, ByokFactory> = {};

export class ProviderNotConfiguredError extends Error {
  constructor(provider: string) {
    super(`No adapter for provider "${provider}" yet. Use the simulated model, or add an adapter in backend/engine/src/providers.`);
    this.name = 'ProviderNotConfiguredError';
  }
}
