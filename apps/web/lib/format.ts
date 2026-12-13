export const money = (cents: number) => `₹ ${(cents / 100).toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
export const date = (v: string | null | undefined) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const time = (v: string) => new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
export const dateTime = (v: string) => `${date(v)}, ${new Date(v).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
export const today = () => new Date().toISOString().slice(0, 10);
export const label = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace(/\bAi\b/, 'AI');
