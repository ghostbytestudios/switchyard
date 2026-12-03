'use client';

export type ChaosForm = { failureRate: number; malformedRate: number; maxLatency: number; seed: number };

export function ChaosStrip({ value, onChange }: { value: ChaosForm; onChange: (v: ChaosForm) => void }) {
  const set = <K extends keyof ChaosForm>(key: K, v: ChaosForm[K]) => onChange({ ...value, [key]: v });
  return (
    <section className="chaos" aria-labelledby="chaos-h">
      <h2 id="chaos-h">Fault injection</h2>
      <div className="field">
        <label htmlFor="chaos-fail">Failure rate</label>
        <input
          id="chaos-fail"
          className="range"
          type="range"
          min={0}
          max={50}
          value={Math.round(value.failureRate * 100)}
          aria-valuetext={`${Math.round(value.failureRate * 100)} percent`}
          onChange={(e) => set('failureRate', Number(e.target.value) / 100)}
        />
        <span className="value">{Math.round(value.failureRate * 100)}%</span>
      </div>
      <div className="field">
        <label htmlFor="chaos-bad">Bad output</label>
        <input
          id="chaos-bad"
          className="range"
          type="range"
          min={0}
          max={50}
          value={Math.round(value.malformedRate * 100)}
          aria-valuetext={`${Math.round(value.malformedRate * 100)} percent`}
          onChange={(e) => set('malformedRate', Number(e.target.value) / 100)}
        />
        <span className="value">{Math.round(value.malformedRate * 100)}%</span>
      </div>
      <div className="field">
        <label htmlFor="chaos-lat">Max latency</label>
        <input
          id="chaos-lat"
          className="range"
          type="range"
          min={0}
          max={3000}
          step={100}
          value={value.maxLatency}
          aria-valuetext={`${value.maxLatency} milliseconds`}
          onChange={(e) => set('maxLatency', Number(e.target.value))}
        />
        <span className="value">{value.maxLatency}ms</span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <label htmlFor="chaos-seed">Seed</label>
        <input
          id="chaos-seed"
          type="number"
          value={value.seed}
          onChange={(e) => set('seed', Number(e.target.value) || 1)}
          style={{ width: 90, fontFamily: 'var(--font-mono)', fontSize: 12 }}
        />
        <button type="button" className="btn btn-sm" onClick={() => set('seed', Math.floor(Math.random() * 99_999) + 1)}>
          New seed
        </button>
      </div>
    </section>
  );
}
