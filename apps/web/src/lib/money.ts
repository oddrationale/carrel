/** Money as Carrel writes it: "$3.10", "$10", "About $5.80", "Approve up to $7". */

/** "$3.10"; whole dollars without cents ("$10") when `whole` or the amount is a whole number. */
export function usd(n: number, opts: { whole?: boolean } = {}): string {
  const v = Math.max(0, n);
  if (opts.whole || Math.abs(v - Math.round(v)) < 0.005)
    return `$${Math.round(v).toLocaleString('en-US')}`;
  return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Spent so far: always with cents, "$0.70". Under half a cent: "$0.00". */
export function usdCents(n: number): string {
  return `$${Math.max(0, n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** An estimate: "About $58" from $10 up, "About $5.80" below, "Less than a cent" for tiny ones. */
export function aboutUsd(n: number): string {
  if (n < 0.005) return 'Less than a cent';
  if (n >= 10) return `About $${Math.round(n).toLocaleString('en-US')}`;
  return `About ${usdCents(n)}`;
}

/** "$3.10 of your $10 monthly limit" */
export function spendingLine(monthUsd: number, limitUsd: number): string {
  return `${usdCents(monthUsd)} of your ${usd(limitUsd)} monthly limit`;
}

/** "1.2 million characters", "140,000 characters" */
export function characters(n: number): string {
  if (n >= 950_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')} million characters`;
  if (n >= 10_000) return `${(Math.round(n / 1000) * 1000).toLocaleString('en-US')} characters`;
  return `${n.toLocaleString('en-US')} characters`;
}

/** "about 25 minutes", "about 1 hour 20 minutes", "about 3 hours" */
export function aboutMinutes(min: number): string {
  const m = Math.max(1, Math.round(min));
  if (m < 60) return `about ${m} minute${m === 1 ? '' : 's'}`;
  if (m >= 180) return `about ${Math.round(m / 60)} hours`;
  const h = Math.floor(m / 60);
  const r = Math.round((m % 60) / 5) * 5;
  const hs = `${h} hour${h === 1 ? '' : 's'}`;
  return r === 0 || r === 60
    ? `about ${r === 60 ? h + 1 : h} hour${h === 1 && r !== 60 ? '' : 's'}`
    : `about ${hs} ${r} minutes`;
}
