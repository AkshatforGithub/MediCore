'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Shell } from '@/components/Shell';
import { Button, Card, Chip, ErrorAlert, PageTitle, QueryState, Select, Table } from '@/components/ui';
import { api } from '@/lib/api';
import { label } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Audit { id: number; at: string; actor: string | null; actorRole: string | null; action: string; resourceType: string; resourceId: string | null; patientId: number | null; outcome: string; detail: { reason?: string } | null }

function Stat({ k, v, sub }: { k: string; v: string; sub?: string }) {
  return (
    <div className="flex flex-[1_1_200px] flex-col gap-1.5 rounded-xl border border-gray-200 bg-white p-5">
      <div className="text-[13px] text-gray-600">{k}</div>
      <div className="text-[26px] font-bold">{v}</div>
      {sub && <div className="text-xs text-gray-600">{sub}</div>}
    </div>
  );
}

export default function AdminPage() {
  const { session } = useSession();
  const on = !!session && session.role === 'admin';
  const util = useQuery({ queryKey: ['an', 'utilization'], queryFn: () => api<{ data: { doctor: string; utilization: string; booked: number; capacity: number; no_shows: number }[] }>('/v1/ai/analytics/utilization'), enabled: on });
  const wait = useQuery({ queryKey: ['an', 'wait'], queryFn: () => api<{ data: { avg_wait_minutes: number | null; avg_lead_days: number | null; visits: number } }>('/v1/ai/analytics/wait-times'), enabled: on });
  const labs = useQuery({ queryKey: ['an', 'labs'], queryFn: () => api<{ data: { test_code: string; avg_hours: string; resulted: number; pending: number }[] }>('/v1/ai/analytics/lab-turnaround'), enabled: on });
  const pop = useQuery({ queryKey: ['an', 'pop'], queryFn: () => api<{ data: { total: number } }>('/v1/ai/analytics/population'), enabled: on });

  const booked = util.data?.data.reduce((s, r) => s + r.booked, 0) ?? 0;
  const cap = util.data?.data.reduce((s, r) => s + r.capacity, 0) ?? 0;
  const labAvg = labs.data?.data.length ? labs.data.data.reduce((s, r) => s + Number(r.avg_hours) * r.resulted, 0) / labs.data.data.reduce((s, r) => s + r.resulted, 0) : null;
  const analyticsError = util.error ?? wait.error ?? labs.error ?? pop.error;

  return (
    <Shell roles={['admin']}>
      <PageTitle title="Admin" sub="Operations for the last 30 days and every access to patient records." />
      {analyticsError ? <ErrorAlert error={analyticsError} /> : (
        <div className="flex flex-wrap gap-4">
          <Stat k="Slot utilisation" v={cap ? `${Math.round((booked / cap) * 100)}%` : '—'} sub={`${booked} of ${cap} slots`} />
          <Stat k="Average wait" v={wait.data?.data.avg_wait_minutes != null ? `${wait.data.data.avg_wait_minutes} min` : '—'} sub={wait.data ? `${wait.data.data.visits} completed visits` : undefined} />
          <Stat k="Lab turnaround" v={labAvg != null ? `${labAvg.toFixed(1)} h` : '—'} sub="Order to result" />
          <Stat k="Patients" v={pop.data ? String(pop.data.data.total) : '—'} />
        </div>
      )}
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[1_1_480px] flex-col gap-6">
          <Card title="Utilisation by doctor">
            <QueryState q={util}>
              {(d) => (
                <Table head={['Doctor', 'Booked', 'Capacity', 'No-shows', 'Utilisation']} widths={[32, 16, 18, 16, 18]}>
                  {d.data.map((r) => <tr key={r.doctor}><td>{r.doctor}</td><td>{r.booked}</td><td>{r.capacity}</td><td>{r.no_shows}</td><td>{Math.round(Number(r.utilization) * 100)}%</td></tr>)}
                </Table>
              )}
            </QueryState>
          </Card>
        </div>
        <div className="flex min-w-0 flex-[1_1_380px] flex-col gap-6">
          <Card title="Lab turnaround by test">
            <QueryState q={labs} empty={(d) => d.data.length === 0}>
              {(d) => (
                <Table head={['Test', 'Resulted', 'Avg hours', 'Pending']} widths={[30, 22, 26, 22]}>
                  {d.data.map((r) => <tr key={r.test_code}><td>{r.test_code}</td><td>{r.resulted}</td><td>{r.avg_hours}</td><td>{r.pending}</td></tr>)}
                </Table>
              )}
            </QueryState>
          </Card>
          <Notifications />
        </div>
      </div>
      <AuditLog />
    </Shell>
  );
}

function AuditLog() {
  const [outcome, setOutcome] = useState('');
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['audit', outcome, page],
    queryFn: () => api<{ data: Audit[]; meta: { total: number; pageSize: number } }>(`/v1/audit-logs?page=${page}&pageSize=15${outcome ? `&outcome=${outcome}` : ''}`),
  });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.meta.total / q.data.meta.pageSize)) : 1;
  return (
    <Card title="Audit log" right={
      <Select aria-label="Filter" className="w-40" value={outcome} onChange={(e) => { setOutcome(e.target.value); setPage(1); }}>
        <option value="">All actions</option><option value="denied">Denied only</option><option value="allowed">Allowed only</option>
      </Select>}>
      <QueryState q={q} empty={(d) => d.data.length === 0}>
        {(d) => (
          <>
            <Table head={['Time', 'User', 'Action', 'Record', 'Result']} widths={[18, 24, 24, 18, 16]}>
              {d.data.map((a) => (
                <tr key={a.id}>
                  <td className="whitespace-nowrap">{new Date(a.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                  <td>{a.actor ?? '—'}{a.actorRole && <div className="text-xs text-gray-600">{label(a.actorRole)}</div>}</td>
                  <td>{label(a.action)}{a.detail?.reason && a.outcome === 'denied' && <div className="text-xs text-gray-600">{label(a.detail.reason)}</div>}</td>
                  <td>{a.patientId ? `Patient ${a.patientId}` : a.resourceType}{a.resourceId && a.resourceType !== 'patient' ? ` · ${a.resourceType} ${a.resourceId}` : ''}</td>
                  <td><Chip status={a.outcome} /></td>
                </tr>
              ))}
            </Table>
            <div className="flex items-center justify-end gap-3 text-sm">
              <Button className="h-9" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <span>Page {page} of {pages}</span>
              <Button className="h-9" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          </>
        )}
      </QueryState>
    </Card>
  );
}

function Notifications() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notifications'], queryFn: () => api<{ meta: { pending: number; sent: number; failed: number } }>('/v1/notifications') });
  const retry = useMutation({ mutationFn: () => api('/v1/notifications/retry-failed', { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  return (
    <Card title="Notifications" right={<Button className="h-9" onClick={() => retry.mutate()} disabled={!q.data?.meta.failed}>Retry failed</Button>}>
      <QueryState q={q}>
        {(d) => (
          <div className="flex gap-6 text-sm">
            <span>Sent <strong>{d.meta.sent}</strong></span><span>Pending <strong>{d.meta.pending}</strong></span><span>Failed <strong>{d.meta.failed}</strong></span>
          </div>
        )}
      </QueryState>
      <ErrorAlert error={retry.error} />
    </Card>
  );
}
