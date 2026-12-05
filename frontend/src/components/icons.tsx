import type { NodeType } from '@switchyard/shared';

type P = { size?: number; color?: string };
const base = (size: number, color: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: color,
  strokeWidth: 1.8,
  'aria-hidden': true as const,
});

export function Logo({ size = 22, color = 'var(--accent)' }: P) {
  return (
    <svg {...base(size, color)} strokeWidth={2}>
      <path d="M3 6h7c3 0 4 2 5.5 6S18 18 21 18" />
      <path d="M3 18h18" />
      <circle cx="10" cy="6" r="1.6" fill={color} />
    </svg>
  );
}

const nodePaths: Record<NodeType, string> = {
  trigger: 'M13 2L4 14h7l-1 8 9-12h-7z',
  schedule: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  agent: 'M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z',
  tool: 'M8 4H5v16h3M16 4h3v16h-3',
  http: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9s1.300-6.4 3.8-9z',
  router: 'M3 12h6l5-7h7M9 12l5 7h7',
  model_router: 'M3 12h5l5-7h8M8 12l5 7h8M5 3.5l.9 2.1L8 6.500l-2.100.9L5 9.500l-.9-2.100L2 6.500l2.100-.9z',
  foreach: 'M4 12a8 8 0 0 1 13.700-5.700L20 8.500M20 4v4.500h-4.500M20 12a8 8 0 0 1-13.700 5.700L4 15.500M4 20v-4.500h4.500',
  loop: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3',
  subworkflow: 'M4 4h7v6H4zM13 14h7v6h-7zM7.500 10v4a3 3 0 0 0 3 3H13',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.500 4l-3 16',
  approval: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20a6 6 0 0 1 12 0M16 11l2 2 4-4',
  output: 'M4 12l16-8-6 16-2-6z',
  note: 'M5 4h14v12l-4 4H5zM15 20v-4h4',
};

export function NodeIcon({ type, size = 18, color = 'var(--muted)' }: P & { type: NodeType }) {
  return (
    <svg {...base(size, color)}>
      <path d={nodePaths[type]} />
    </svg>
  );
}

export function StatusIcon({ status }: { status: string }) {
  const common = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', strokeWidth: 2, role: 'img' as const };
  switch (status) {
    case 'done':
      return (
        <svg {...common} stroke="var(--ok)" aria-label="Done">
          <circle cx="12" cy="12" r="9" />
          <path d="M8 12.5l2.5 2.5L16 9.5" />
        </svg>
      );
    case 'running':
      return (
        <svg {...common} strokeWidth={2.5} aria-label="Running">
          <circle cx="12" cy="12" r="8" stroke="var(--line-strong)" />
          <path d="M12 4a8 8 0 0 1 8 8" stroke="var(--accent)" />
        </svg>
      );
    case 'waiting':
      return (
        <svg {...common} stroke="var(--warn)" aria-label="Waiting for approval">
          <circle cx="12" cy="12" r="9" />
          <path d="M10 9v6M14 9v6" />
        </svg>
      );
    case 'failed':
      return (
        <svg {...common} stroke="var(--danger)" aria-label="Failed">
          <circle cx="12" cy="12" r="9" />
          <path d="M9 9l6 6M15 9l-6 6" />
        </svg>
      );
    case 'skipped':
      return (
        <svg {...common} stroke="var(--muted)" aria-label="Skipped">
          <circle cx="12" cy="12" r="9" strokeDasharray="3 3" />
          <path d="M8 12h8" />
        </svg>
      );
    default:
      return (
        <svg {...common} stroke="var(--muted-2)" aria-label="Not started">
          <circle cx="12" cy="12" r="8" />
        </svg>
      );
  }
}

export function RailIcon({ name }: { name: 'workflows' | 'runs' | 'keys' | 'connectors' | 'api' | 'members' | 'audit' }) {
  const d = {
    workflows: 'M3 3h7v7H3zM14 14h7v7h-7zM6.5 10v4a3 3 0 0 0 3 3H14',
    runs: 'M4 6h10M4 12h16M4 18h7',
    keys: 'M11 12l9-9M17 6l2 2M15 8l2 2M12 15a4 4 0 1 1-8 0 4 4 0 0 1 8 0z',
    connectors: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
    api: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14',
    members: 'M12.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a5.5 5.5 0 0 1 3.5 6',
    audit: 'M6 3h9l4 4v14H6zM9 12h7M9 16h5',
  }[name];
  return (
    <svg {...base(20, 'currentColor')}>
      <path d={d} />
    </svg>
  );
}
