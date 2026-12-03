const pad = (n: string) => n.padStart(2, '0');
const isNum = (s: string | undefined) => s !== undefined && /^\d+$/.test(s);
const days: Record<string, string> = { '*': 'Daily', '1-5': 'Weekdays', '0,6': 'Weekends', '6,0': 'Weekends' };
const weekday = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];

export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return cron;
  const [min, hour, dom, mon, dow] = parts as [string, string, string, string, string];
  if (dom !== '*' || mon !== '*') return cron;
  if (min === '*' && hour === '*' && dow === '*') return 'Every minute';
  const step = /^\*\/(\d+)$/.exec(min);
  if (step && hour === '*' && dow === '*') return `Every ${step[1]} minutes`;
  if (isNum(min) && hour === '*' && dow === '*') return `Hourly at :${pad(min)}`;
  if (isNum(min) && isNum(hour)) {
    const prefix = days[dow] ?? (isNum(dow) ? weekday[Number(dow)] : undefined);
    if (prefix) return `${prefix} at ${pad(hour)}:${pad(min)}`;
  }
  return cron;
}
