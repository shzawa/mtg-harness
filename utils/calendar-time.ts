// Day view's clock and event ranges are wall times in Calendar's display zone.
export interface DayClock {
  date: string;
  minute?: number;
}

export function dayClock(now: Date, zone?: string): DayClock {
  const offset = zone?.match(/^(?:GMT|UTC)(?:([+\-−])(\d{1,2})(?::?(\d{2}))?)?$/i);
  if (offset) {
    const minutes =
      (Number(offset[2] ?? 0) * 60 + Number(offset[3] ?? 0)) *
      (offset[1] && offset[1] !== '+' ? -1 : 1);
    const local = new Date(now.getTime() + minutes * 60_000);
    return {
      date: local.toISOString().slice(0, 10),
      minute: local.getUTCHours() * 60 + local.getUTCMinutes(),
    };
  }
  const opts: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: zone })
        .formatToParts(now)
        .map(({ type, value }) => [type, value]),
    );
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      minute: zone ? Number(parts.hour) * 60 + Number(parts.minute) : undefined,
    };
  } catch {
    return dayClock(now);
  }
}

function clockTime(value: string) {
  const match = /^(午前|午後)?\s*(\d{1,2})(?::(\d{1,2})|時(?:(\d{1,2})分?)?)?\s*(am|pm)?$/i.exec(
    value.trim().replace(/まで$/, ''),
  );
  if (!match) return;
  const h = Number(match[2]),
    m = Number(match[3] ?? match[4] ?? 0);
  const meridiem = match[1] || match[5]?.toLowerCase();
  if (m > 59 || h > 23 || (meridiem && (h > 12 || (h === 0 && meridiem !== '午前')))) return;
  const pm = meridiem === '午後' || meridiem === 'pm';
  return { minute: (meridiem ? (h % 12) + (pm ? 12 : 0) : h) * 60 + m, meridiem, hour: h };
}

// Examples of Calendar's accessible chip labels start "9am to 10am, …"
// or "09:00～10:00、「…」". Ambiguous dates or zones stay unresolved.
export function rangeOnDay(label: string, clock: DayClock): boolean | undefined {
  const prefix = label.split(/[,、]/)[0]?.trim() ?? '';
  if (/^(?:All day|終日)$/i.test(prefix)) return true;
  if (clock.minute === undefined) return;
  const [a, b] = prefix.normalize('NFKC').split(/\s*(?:[～〜~–—-]|\bto\b|から)\s*/i);
  const start = a && clockTime(a),
    end = b && clockTime(b);
  if (!start || !end) return;
  let from = start.minute,
    until = end.minute;
  if (!start.meridiem && end.meridiem && start.hour <= 12) {
    from %= 720;
    if (from + 720 < until) from += 720;
  }
  if (!end.meridiem && start.meridiem && end.hour <= 12) {
    until %= 720;
    if (until <= from) until += 720;
  }
  if (until <= from) return;
  return from <= clock.minute + 15 && clock.minute < until;
}
