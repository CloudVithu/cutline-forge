/** Plain dollar formatting for user-facing text: 123456 -> "$1,234.56". */
export function formatCents(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rest = abs % 100;
  const whole = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}$${whole}${rest === 0 ? '' : `.${String(rest).padStart(2, '0')}`}`;
}

/** Always two decimals: 123400 -> "$1,234.00". */
export function formatCentsExact(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}$${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/** "$1,234.50" -> 123450; "120K" -> 12000000; "1.2M" -> 120000000; blank -> null. */
export function parseMoneyToCents(raw: string): number | null {
  const s = raw.replace(/[\s,]/g, '').replace(/^\$|^USD/i, '').replace(/(USD|\$)$/i, '');
  const m = /^(-?\d+(?:\.\d+)?)([kKmMbB]?)$/.exec(s);
  if (!m) return null;
  const mult = { '': 1, k: 1e3, m: 1e6, b: 1e9 }[m[2]!.toLowerCase() as '' | 'k' | 'm' | 'b'];
  const cents = Math.round(Number(m[1]) * mult * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}
