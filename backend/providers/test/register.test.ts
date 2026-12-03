import { describe, expect, it } from 'vitest';
import type { ByokFactory } from '@switchyard/engine';
import { registerByokProviders } from '../src';

describe('registerByokProviders', () => {
  it('installs the anthropic and openai factories', () => {
    const target: Record<string, ByokFactory> = {};
    registerByokProviders(target);
    expect(Object.keys(target).sort()).toEqual(['anthropic', 'openai']);
    expect(target.anthropic?.('k', '').id).toContain('anthropic:');
    expect(target.openai?.('k', '').id).toBe('openai:gpt-4o');
  });
});
