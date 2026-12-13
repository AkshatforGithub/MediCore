'use client';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { ApiError } from '@/lib/api';

export function Card({ title, right, children }: { title?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3.5 rounded-xl border border-gray-200 bg-white p-5">
      {(title || right) && (
        <div className="flex items-center justify-between gap-3">
          {title && <h2 className="shrink-0 text-base font-semibold">{title}</h2>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageTitle({ title, sub, right }: { title: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{title}</h1>
        {sub && <p className="text-sm text-gray-600">{sub}</p>}
      </div>
      {right}
    </div>
  );
}

export function Button({ variant = 'secondary', className = '', ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' }) {
  const styles = {
    primary: 'bg-teal-700 text-white hover:bg-teal-800 border-transparent',
    secondary: 'bg-white text-gray-900 border-gray-300 hover:bg-gray-50',
    danger: 'bg-white text-red-700 border-red-300 hover:bg-red-50',
  }[variant];
  return (
    <button
      type="button"
      {...p}
      className={`inline-flex h-10 items-center justify-center rounded-lg border px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${styles} ${className}`}
    />
  );
}

const CHIP: Record<string, string> = {
  green: 'bg-green-100 text-green-800', blue: 'bg-blue-100 text-blue-800', amber: 'bg-amber-100 text-amber-800',
  gray: 'bg-gray-100 text-gray-700', red: 'bg-red-100 text-red-800',
};
const STATUS_COLOR: Record<string, string> = {
  booked: 'green', checked_in: 'blue', completed: 'gray', cancelled: 'gray', no_show: 'red',
  scheduled: 'gray', in_progress: 'blue', draft: 'gray', active: 'green',
  ordered: 'gray', collected: 'blue', resulted: 'green',
  unpaid: 'amber', partially_paid: 'blue', paid: 'green', void: 'gray',
  normal: 'green', high: 'amber', low: 'amber', allowed: 'green', denied: 'red',
  granted: 'green', revoked: 'red', waiting: 'amber', awaiting_approval: 'amber', done: 'green',
  rejected: 'gray', escalated: 'red', failed: 'red', sent: 'green', pending: 'amber',
};
export function Chip({ status, children }: { status: string; children?: ReactNode }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${CHIP[STATUS_COLOR[status] ?? 'gray']}`}>
      {children ?? status.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}
    </span>
  );
}

const control = 'h-10 w-full rounded-lg border border-gray-300 bg-white px-2.5 text-sm text-gray-900 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20';

export function Field({ label, id, error, children }: { label: string; id: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex min-w-[160px] flex-1 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium text-gray-700">{label}</label>
      {children}
      {error && <span className="text-xs text-red-700">{error}</span>}
    </div>
  );
}
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={`${control} ${p.className ?? ''}`} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={`${control} ${p.className ?? ''}`} />;

export function Alert({ kind = 'error', children }: { kind?: 'error' | 'success' | 'info'; children: ReactNode }) {
  const s = { error: 'border-red-200 bg-red-50 text-red-800', success: 'border-green-200 bg-green-50 text-green-800', info: 'border-gray-200 bg-gray-50 text-gray-700' }[kind];
  return <div role={kind === 'error' ? 'alert' : 'status'} className={`rounded-lg border px-3.5 py-2.5 text-sm ${s}`}>{children}</div>;
}

export function ErrorAlert({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? error.message : 'Something went wrong';
  const details = error instanceof ApiError ? error.details : undefined;
  return (
    <Alert>
      {msg}
      {details && details.length > 0 && (
        <ul className="mt-1 list-disc pl-5">{details.map((d) => <li key={d.path + d.message}>{d.path ? `${d.path}: ` : ''}{d.message}</li>)}</ul>
      )}
    </Alert>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return <p className="py-6 text-center text-sm text-gray-600" role="status">{label}</p>;
}
export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-gray-600">{children}</p>;
}

/** Renders loading, error and empty states around a query result. */
export function QueryState<T>({ q, empty, children }: { q: { isPending: boolean; error: unknown; data?: T }; empty?: (d: T) => boolean; children: (d: T) => ReactNode }) {
  if (q.isPending) return <Loading />;
  if (q.error) return <ErrorAlert error={q.error} />;
  if (q.data === undefined) return null;
  if (empty?.(q.data)) return <Empty>Nothing here yet.</Empty>;
  return <>{children(q.data)}</>;
}

export function Table({ head, children, widths }: { head: string[]; widths?: number[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-[10px] border border-gray-200">
      <table className="w-full border-separate border-spacing-0 bg-white text-sm">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={h + i} scope="col" style={widths ? { width: `${widths[i]}%` } : undefined}
                className="border-b border-gray-200 bg-gray-50 px-3.5 py-2.5 text-left font-semibold text-gray-700">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="[&_td]:border-b [&_td]:border-gray-200 [&_td]:px-3.5 [&_td]:py-2.5 [&_tr:last-child_td]:border-b-0">{children}</tbody>
      </table>
    </div>
  );
}
