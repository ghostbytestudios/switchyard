import { describe, expect, it } from 'vitest';
import { checkSchema, stripCodeFence } from '../src/schema-check';

const schema = {
  type: 'object',
  required: ['category', 'score'],
  additionalProperties: false,
  properties: {
    category: { type: 'string', enum: ['billing', 'technical'] },
    score: { type: 'number', minimum: 0, maximum: 1 },
    tags: { type: 'array', items: { type: 'string' } },
    count: { type: ['integer', 'null'] },
  },
};

describe('checkSchema', () => {
  it('gives no error for a value that matches', () => {
    expect(checkSchema({ category: 'billing', score: 1, tags: ['a'], count: null }, schema)).toBeUndefined();
  });

  it('gives the first problem with its path', () => {
    const cases: [unknown, string][] = [
      ['x', '$: expected type object'],
      [{ category: 'billing' }, '$: the property "score" is missing'],
      [{ category: 'sales', score: 0.5 }, '$.category: the value is not in the enum'],
      [{ category: 'billing', score: 2 }, '$.score: the value is greater than the maximum'],
      [{ category: 'billing', score: 0.5, tags: ['a', 3] }, '$.tags[1]: expected type string'],
      [{ category: 'billing', score: 0.5, count: 1.5 }, '$.count: expected type integer or null'],
      [{ category: 'billing', score: 0.5, extra: true }, '$: the property "extra" is not permitted'],
    ];
    for (const [value, expected] of cases) expect(checkSchema(value, schema)).toBe(expected);
  });

  it('removes a code fence around the JSON', () => {
    expect(stripCodeFence('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripCodeFence('  {"a":1} ')).toBe('{"a":1}');
  });
});
