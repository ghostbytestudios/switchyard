'use client';

import { useEffect, useReducer } from 'react';
import type { StoredRunEvent } from '@switchyard/shared';
import { applyEvent, emptyRun, isTerminal, type RunView } from './run-state';

type Action = { type: 'reset' } | { type: 'event'; event: StoredRunEvent };

function reducer(state: RunView, action: Action): RunView {
  return action.type === 'reset' ? emptyRun() : applyEvent(state, action.event);
}

/**
 * Streams a run's events over SSE. The server closes each stream after a few
 * seconds (serverless functions are short-lived); EventSource reconnects with
 * Last-Event-ID and picks up where it left off, so nothing is missed.
 */
export function useRun(runId: string | null): RunView {
  const [view, dispatch] = useReducer(reducer, undefined, emptyRun);

  useEffect(() => {
    dispatch({ type: 'reset' });
    if (!runId) return;
    const source = new EventSource(`/api/runs/${runId}/events`);
    source.onmessage = (msg) => {
      const event = JSON.parse(msg.data) as StoredRunEvent;
      dispatch({ type: 'event', event });
      if (event.type === 'run.completed' && isTerminal(event.status)) source.close();
    };
    return () => source.close();
  }, [runId]);

  return view;
}
