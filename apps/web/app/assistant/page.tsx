'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Shell } from '@/components/Shell';
import { Alert, Button, Card, Chip, Empty, ErrorAlert, Field, Input, PageTitle, Select } from '@/components/ui';
import { api, stream } from '@/lib/api';
import { date, time } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Source { n: number; type: string; id: number; label: string; text: string }
interface Run {
  id: number; status: string; step: number;
  proposal: { startsAt: string; endsAt: string; reason: string } | null;
  state: { history?: { event: string; at: string }[]; result?: { appointmentId: number } };
}

const STEPS: { key: string; label: string }[] = [
  { key: 'planned', label: 'Plan the follow-up' },
  { key: 'proposed', label: 'Search free slots and propose one' },
  { key: 'approved', label: 'Your approval' },
  { key: 'booked', label: 'Book the appointment' },
];

export default function AssistantPage() {
  const { session } = useSession();
  const patients = useQuery({ queryKey: ['patients', ''], queryFn: () => api<{ data: { id: number; name: string; mrn: string }[] }>('/v1/patients?pageSize=100'), enabled: !!session });
  const status = useQuery({ queryKey: ['ai-status'], queryFn: () => api<{ data: { enabled: boolean } }>('/v1/ai/status'), enabled: !!session });
  const [pid, setPid] = useState<number | null>(null);
  const patient = pid ?? patients.data?.data[0]?.id ?? null;
  const name = patients.data?.data.find((p) => p.id === patient)?.name ?? '';

  return (
    <Shell roles={['doctor']}>
      <PageTitle title="Assistant" sub="Summaries and suggested actions from your patients' records."
        right={patients.data && (
          <div className="w-72"><label htmlFor="ap" className="sr-only">Patient</label>
            <Select id="ap" value={patient ?? ''} onChange={(e) => setPid(Number(e.target.value))}>
              {patients.data.data.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.mrn})</option>)}
            </Select>
          </div>
        )} />
      {status.data && !status.data.data.enabled && (
        <Alert kind="info">The assistant is turned off or unavailable. Patient records, booking and every other page work as usual.</Alert>
      )}
      {patient && (
        <div className="flex flex-wrap items-start gap-6">
          <div className="flex min-w-0 flex-[1_1_520px] flex-col gap-6">
            <Summary key={`s-${patient}`} patientId={patient} name={name} />
            <Search key={`q-${patient}`} patientId={patient} />
          </div>
          <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-6">
            <Agent key={`a-${patient}`} patientId={patient} name={name} />
          </div>
        </div>
      )}
    </Shell>
  );
}

function Summary({ patientId, name }: { patientId: number; name: string }) {
  const [text, setText] = useState('');
  const [sources, setSources] = useState<Source[]>([]);
  const [cid, setCid] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'streaming' | 'done' | 'stopped'>('idle');
  const [done, setDone] = useState<{ grounded?: boolean; degraded?: boolean; notice?: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [feedback, setFeedback] = useState<boolean | null>(null);
  const ctrl = useRef<AbortController | null>(null);

  async function run() {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setText(''); setSources([]); setDone(null); setError(null); setFeedback(null); setState('streaming');
    try {
      await stream(`/v1/ai/patients/${patientId}/summary`, c.signal, (ev, data) => {
        if (ev === 'meta') { setSources(data.sources as Source[]); setCid(data.correlationId as string); }
        if (ev === 'token') setText((t) => t + (data.text as string));
        if (ev === 'done') setDone(data);
        if (ev === 'error') setError(new Error(String(data.message)));
      });
      setState('done');
    } catch (e) {
      if ((e as Error).name === 'AbortError') setState('stopped');
      else { setError(e); setState('idle'); }
    }
  }

  const sendFeedback = useMutation({
    mutationFn: (helpful: boolean) => api('/v1/ai/feedback', { method: 'POST', body: { correlationId: cid, helpful } }),
    onSuccess: (_d, helpful) => setFeedback(helpful),
  });

  // Turn "[3]" citations into links to the matching source line.
  const parts = text.split(/(\[\d+\])/g);

  return (
    <Card title={`Summary · ${name}`} right={state === 'streaming'
      ? <Button onClick={() => ctrl.current?.abort()}>Stop</Button>
      : <Button variant="primary" onClick={run}>{state === 'idle' ? 'Summarise' : 'Regenerate'}</Button>}>
      {error ? <ErrorAlert error={error} /> : null}
      {state === 'idle' && !error && <Empty>Writes a short summary from this patient&apos;s record, with a source for every sentence.</Empty>}
      {(text || state === 'streaming') && (
        <div className="text-sm leading-relaxed" aria-live="polite">
          {parts.map((p, i) => /^\[\d+\]$/.test(p)
            ? <a key={i} href={`#src-${p.slice(1, -1)}`} className="text-teal-700">{p}</a>
            : <span key={i}>{p}</span>)}
          {state === 'streaming' && <span className="text-gray-400">▍</span>}
        </div>
      )}
      {state === 'stopped' && <p className="text-xs text-gray-600">Stopped.</p>}
      {done && (
        <p className="text-xs text-gray-600">
          {done.notice} {done.degraded ? 'Written by the backup model.' : ''} {done.grounded === false ? 'Some sentences have no source; treat them with care.' : ''}
        </p>
      )}
      {sources.length > 0 && (
        <ol className="flex flex-col gap-1.5 border-t border-gray-200 pt-3 text-[13px] text-gray-700">
          {sources.map((s) => <li key={s.n} id={`src-${s.n}`}><span className="font-medium">[{s.n}] {s.label}</span> — {s.text}</li>)}
        </ol>
      )}
      {state === 'done' && cid && (
        <div className="flex flex-wrap items-center gap-2">
          {feedback === null ? (
            <>
              <Button className="h-9" onClick={() => sendFeedback.mutate(true)}>Helpful</Button>
              <Button className="h-9" onClick={() => sendFeedback.mutate(false)}>Not helpful</Button>
            </>
          ) : <span className="text-xs text-gray-600">Thanks for the feedback.</span>}
        </div>
      )}
    </Card>
  );
}

function Search({ patientId }: { patientId: number }) {
  const [query, setQuery] = useState('');
  const m = useMutation({
    mutationFn: () => api<{ data: { id: number; source_type: string; source_id: number; content: string; score: number }[] }>('/v1/ai/search', { method: 'POST', body: { query, patientId } }),
  });
  const reindex = useMutation({ mutationFn: () => api<{ data: { indexed: number; skipped: number } }>(`/v1/ai/patients/${patientId}/reindex`, { method: 'POST' }) });
  return (
    <Card title="Search the record" right={<Button className="h-9" onClick={() => reindex.mutate()} disabled={reindex.isPending}>Update index</Button>}>
      <form className="flex flex-wrap items-end gap-2.5" onSubmit={(e) => { e.preventDefault(); if (query.trim().length > 1) m.mutate(); }}>
        <Field label="Question or keywords" id="sq"><Input id="sq" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="e.g. cholesterol" /></Field>
        <Button type="submit" disabled={m.isPending}>Search</Button>
      </form>
      {reindex.data && <p className="text-xs text-gray-600">Index updated: {reindex.data.data.indexed} changed, {reindex.data.data.skipped} unchanged.</p>}
      <ErrorAlert error={m.error ?? reindex.error} />
      {m.data && (m.data.data.length === 0 ? <Empty>No matches. Try updating the index first.</Empty> : (
        <ul className="flex flex-col gap-2 text-sm">
          {m.data.data.map((h) => (
            <li key={h.id} className="rounded-lg border border-gray-200 p-3">
              <div className="mb-1 text-xs text-gray-600">{h.source_type.replace('_', ' ')} {h.source_id} · match {Math.round(h.score * 100)}%</div>
              {h.content}
            </li>
          ))}
        </ul>
      ))}
    </Card>
  );
}

function Agent({ patientId, name }: { patientId: number; name: string }) {
  const [run, setRun] = useState<Run | null>(null);
  const start = useMutation({
    mutationFn: () => api<{ data: Run }>('/v1/ai/agent/runs', { method: 'POST', body: { patientId, reason: 'Follow-up' } }),
    onSuccess: (r) => setRun(r.data),
  });
  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'reject') => api<{ data: Run }>(`/v1/ai/agent/runs/${run!.id}/decision`, { method: 'POST', body: { decision } }),
    onSuccess: (r) => setRun(r.data),
  });
  const events = new Set(run?.state.history?.map((h) => h.event) ?? []);

  return (
    <Card title="Agent · Book follow-up" right={run && <Chip status={run.status} />}>
      {!run ? (
        <>
          <p className="text-sm text-gray-700">Finds the next free slot with you for {name} and books it after you approve.</p>
          <ErrorAlert error={start.error} />
          <div><Button variant="primary" onClick={() => start.mutate()} disabled={start.isPending}>{start.isPending ? 'Working…' : 'Start'}</Button></div>
        </>
      ) : (
        <>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
            {STEPS.map((s) => {
              const doneStep = events.has(s.key) || (s.key === 'approved' && events.has('booked'));
              const waiting = s.key === 'approved' && run.status === 'awaiting_approval';
              return <li key={s.key} className={waiting ? 'font-semibold' : doneStep ? '' : 'text-gray-500'}>{s.label} — {doneStep ? 'done' : waiting ? 'waiting' : run.status === 'rejected' && s.key !== 'planned' && s.key !== 'proposed' ? 'skipped' : 'not started'}</li>;
            })}
          </ol>
          {run.proposal && (
            <div className="flex flex-col gap-1 rounded-[10px] border border-gray-200 p-3.5">
              <div className="text-xs text-gray-600">{run.status === 'done' ? 'Booked' : 'Proposed'}</div>
              <div className="text-[15px] font-semibold">{date(run.proposal.startsAt)}, {time(run.proposal.startsAt)} – {time(run.proposal.endsAt)} UTC</div>
              <div className="text-[13px] text-gray-700">{run.proposal.reason}</div>
            </div>
          )}
          {run.status === 'escalated' && <Alert kind="info">No free slot was found in the next week. Book manually from Appointments.</Alert>}
          {run.status === 'failed' && <Alert>The booking could not be completed. Nothing was booked twice; try again from Appointments.</Alert>}
          {run.status === 'done' && run.state.result && <Alert kind="success">Appointment booked (#{run.state.result.appointmentId}).</Alert>}
          <ErrorAlert error={decide.error} />
          <div className="flex flex-wrap gap-2.5">
            {run.status === 'awaiting_approval' && (
              <>
                <Button variant="primary" onClick={() => decide.mutate('approve')} disabled={decide.isPending}>{decide.isPending ? 'Booking…' : 'Approve and book'}</Button>
                <Button onClick={() => decide.mutate('reject')} disabled={decide.isPending}>Reject</Button>
              </>
            )}
            {['done', 'rejected', 'escalated', 'failed'].includes(run.status) && <Button onClick={() => { setRun(null); start.reset(); decide.reset(); }}>New run</Button>}
          </div>
        </>
      )}
    </Card>
  );
}
