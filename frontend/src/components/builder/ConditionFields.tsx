'use client';

import type { Condition, ConditionOp } from '@switchyard/shared';

export const opLabel: Record<ConditionOp, string> = {
  equals: 'is equal to',
  not_equals: 'is not equal to',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  matches: 'matches the regular expression',
  gt: 'is more than',
  gte: 'is at least',
  lt: 'is less than',
  lte: 'is at most',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
};

const ops = Object.keys(opLabel) as ConditionOp[];
const noCompare: ConditionOp[] = ['is_empty', 'is_not_empty'];
const textOps: ConditionOp[] = ['equals', 'not_equals', 'contains', 'not_contains', 'starts_with', 'ends_with', 'matches'];

type Match = 'all' | 'any';

type Props = {
  label: string;
  match: Match;
  conditions: Condition[];
  valuePlaceholder: string;
  onChange: (next: { match: Match; conditions: Condition[] }) => void;
};

export function ConditionList({ label, match, conditions, valuePlaceholder, onChange }: Props) {
  const setAt = (i: number, patch: Partial<Condition>) => {
    const next = conditions.map((c, j) => {
      if (j !== i) return c;
      const merged = { ...c, ...patch };
      if (noCompare.includes(merged.op)) delete merged.compare;
      if (!textOps.includes(merged.op) || !merged.ignoreCase) delete merged.ignoreCase;
      if (!merged.value) delete merged.value;
      return merged;
    });
    onChange({ match, conditions: next });
  };
  return (
    <div className="cond-list" role="group" aria-label={label}>
      {conditions.length > 1 && (
        <label className="cond-match">
          <span>Take it when</span>
          <select aria-label={`${label}: how many conditions`} value={match} onChange={(e) => onChange({ match: e.target.value as Match, conditions })}>
            <option value="all">all conditions are true</option>
            <option value="any">one condition or more is true</option>
          </select>
        </label>
      )}
      {conditions.map((c, i) => (
        <div key={i} className="cond">
          <input
            type="text"
            className="mono-input"
            aria-label={`${label}: value ${i + 1}`}
            placeholder={valuePlaceholder}
            value={c.value ?? ''}
            maxLength={2000}
            onChange={(e) => setAt(i, { value: e.target.value })}
          />
          <div className="cond-row">
            <select aria-label={`${label}: operator ${i + 1}`} value={c.op} onChange={(e) => setAt(i, { op: e.target.value as ConditionOp })}>
              {ops.map((op) => (
                <option key={op} value={op}>
                  {opLabel[op]}
                </option>
              ))}
            </select>
            {noCompare.includes(c.op) ? (
              <span />
            ) : (
              <input
                type="text"
                aria-label={`${label}: compare value ${i + 1}`}
                placeholder={c.op === 'matches' ? '^order \\d+' : 'Text, number or template'}
                value={c.compare ?? ''}
                maxLength={2000}
                onChange={(e) => setAt(i, { compare: e.target.value })}
              />
            )}
            <button
              type="button"
              className="btn btn-sm icon-btn"
              aria-label={`${label}: remove condition ${i + 1}`}
              disabled={conditions.length === 1}
              onClick={() => onChange({ match, conditions: conditions.filter((_, j) => j !== i) })}
            >
              ×
            </button>
          </div>
          {textOps.includes(c.op) && (
            <label className="check">
              <input type="checkbox" checked={c.ignoreCase === true} onChange={(e) => setAt(i, { ignoreCase: e.target.checked })} />
              <span>Ignore upper case and lower case</span>
            </label>
          )}
        </div>
      ))}
      {conditions.length < 10 && (
        <button type="button" className="btn btn-sm" onClick={() => onChange({ match, conditions: [...conditions, { op: 'contains', compare: '' }] })}>
          Add condition
        </button>
      )}
    </div>
  );
}
