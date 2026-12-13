'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Shell } from '@/components/Shell';
import { Button, Card, Chip, Empty, ErrorAlert, Field, Input, QueryState, Select, Table } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Encounter {
  id: number; status: 'scheduled' | 'in_progress' | 'completed'; reason: string | null; notes: string | null; createdAt: string;
  patient: { id: number; name: string; mrn: string }; doctor: string;
  diagnoses: { id: number; code: string; description: string }[];
  prescriptions: { id: number; medication: string; dose: string; frequency: string; status: string }[];
  labOrders: { id: number; testCode: string; status: string; orderedAt: string; value: string | null; unit: string | null; flag: string | null }[];
}

const NEXT_RX: Record<string, { to: string; label: string }[]> = {
  draft: [{ to: 'active', label: 'Activate' }, { to: 'cancelled', label: 'Cancel' }],
  active: [{ to: 'completed', label: 'Complete' }, { to: 'cancelled', label: 'Stop' }],
};

export default function EncounterPage() {
  const { id } = useParams<{ id: string }>();
  const { session } = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['encounter', id], queryFn: () => api<{ data: Encounter }>(`/v1/encounters/${id}`), enabled: !!session });
  const refresh = () => qc.invalidateQueries({ queryKey: ['encounter', id] });
  const isDoctor = session?.role === 'doctor';

  const transition = useMutation({ mutationFn: (to: string) => api(`/v1/encounters/${id}/transition`, { method: 'POST', body: { to } }), onSuccess: refresh });
  const rx = useMutation({ mutationFn: (v: { id: number; to: string }) => api(`/v1/prescriptions/${v.id}/transition`, { method: 'POST', body: { to: v.to } }), onSuccess: refresh });

  return (
    <Shell roles={['doctor', 'nurse', 'admin']}>
      <QueryState q={q}>
        {({ data: e }) => {
          const open = e.status !== 'completed' && isDoctor;
          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <h1 className="text-2xl font-bold">Encounter · {e.patient.name}</h1>
                  <p className="text-sm text-gray-600">{e.patient.mrn} · {dateTime(e.createdAt)} · {e.doctor}{e.reason ? ` · ${e.reason}` : ''}</p>
                </div>
                <div className="flex items-center gap-2.5">
                  <Chip status={e.status} />
                  {isDoctor && e.status === 'scheduled' && <Button variant="primary" onClick={() => transition.mutate('in_progress')}>Start encounter</Button>}
                  {isDoctor && e.status === 'in_progress' && <Button variant="primary" onClick={() => transition.mutate('completed')}>Complete encounter</Button>}
                </div>
              </div>
              <ErrorAlert error={transition.error ?? rx.error} />
              <div className="flex flex-wrap items-start gap-6">
                <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-6">
                  <Card title="Diagnoses">
                    {e.diagnoses.length === 0 ? <Empty>No diagnoses recorded.</Empty> : (
                      <ul className="flex list-disc flex-col gap-1.5 pl-5 text-sm">{e.diagnoses.map((d) => <li key={d.id}>{d.code} — {d.description}</li>)}</ul>
                    )}
                    {open && <AddDiagnosis id={e.id} onDone={refresh} />}
                  </Card>
                  <Notes id={e.id} notes={e.notes} editable={open} onDone={refresh} />
                </div>
                <div className="flex min-w-0 flex-[1_1_560px] flex-col gap-6">
                  <Card title="Prescriptions">
                    {e.prescriptions.length === 0 ? <Empty>No prescriptions.</Empty> : (
                      <Table head={['Medicine', 'Dose', 'Frequency', 'Status', '']} widths={[26, 14, 22, 16, 22]}>
                        {e.prescriptions.map((p) => (
                          <tr key={p.id}>
                            <td>{p.medication}</td><td>{p.dose}</td><td>{p.frequency}</td><td><Chip status={p.status} /></td>
                            <td className="whitespace-nowrap">{isDoctor && (NEXT_RX[p.status] ?? []).map((n) => (
                              <Button key={n.to} className="mr-1.5 h-9 px-3 text-[13px]" onClick={() => rx.mutate({ id: p.id, to: n.to })}>{n.label}</Button>
                            ))}</td>
                          </tr>
                        ))}
                      </Table>
                    )}
                    {open && <NewPrescription id={e.id} onDone={refresh} />}
                  </Card>
                  <Card title="Lab orders">
                    {e.labOrders.length === 0 ? <Empty>No lab orders.</Empty> : (
                      <Table head={['Test', 'Ordered', 'Status', 'Result']} widths={[25, 30, 20, 25]}>
                        {e.labOrders.map((l) => (
                          <tr key={l.id}>
                            <td>{l.testCode}</td><td>{dateTime(l.orderedAt)}</td><td><Chip status={l.status} /></td>
                            <td>{l.value ? <>{Number(l.value)} {l.unit} {l.flag && <Chip status={l.flag} />}</> : '—'}</td>
                          </tr>
                        ))}
                      </Table>
                    )}
                    {open && <OrderLab id={e.id} onDone={refresh} />}
                  </Card>
                </div>
              </div>
            </>
          );
        }}
      </QueryState>
    </Shell>
  );
}

function AddDiagnosis({ id, onDone }: { id: number; onDone: () => void }) {
  const m = useMutation({ mutationFn: (b: unknown) => api(`/v1/encounters/${id}/diagnoses`, { method: 'POST', body: b }), onSuccess: onDone });
  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = Object.fromEntries(new FormData(ev.currentTarget)) as Record<string, string>;
    m.mutate({ code: f.code.trim().toUpperCase(), description: f.description }, { onSuccess: () => (ev.target as HTMLFormElement).reset() });
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2.5">
        <Field label="ICD-10 code" id="dx-code"><Input id="dx-code" name="code" placeholder="I10" required /></Field>
        <Field label="Description" id="dx-desc"><Input id="dx-desc" name="description" placeholder="Essential hypertension" required /></Field>
      </div>
      <ErrorAlert error={m.error} />
      <div><Button type="submit" disabled={m.isPending}>Add diagnosis</Button></div>
    </form>
  );
}

function NewPrescription({ id, onDone }: { id: number; onDone: () => void }) {
  const m = useMutation({ mutationFn: (b: unknown) => api(`/v1/encounters/${id}/prescriptions`, { method: 'POST', body: b }), onSuccess: onDone });
  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const form = ev.currentTarget;
    m.mutate(Object.fromEntries(new FormData(form)), { onSuccess: () => form.reset() });
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2.5">
        <Field label="Medicine" id="rx-med"><Input id="rx-med" name="medication" required /></Field>
        <Field label="Dose" id="rx-dose"><Input id="rx-dose" name="dose" placeholder="20 mg" required /></Field>
        <Field label="Frequency" id="rx-freq"><Input id="rx-freq" name="frequency" placeholder="Once daily" required /></Field>
      </div>
      <ErrorAlert error={m.error} />
      <div><Button type="submit" disabled={m.isPending}>New prescription</Button></div>
    </form>
  );
}

function OrderLab({ id, onDone }: { id: number; onDone: () => void }) {
  const tests = useQuery({ queryKey: ['lab-tests'], queryFn: () => api<{ data: { code: string; name: string }[] }>('/v1/lab-tests') });
  const [code, setCode] = useState('');
  const m = useMutation({ mutationFn: () => api(`/v1/encounters/${id}/lab-orders`, { method: 'POST', body: { testCode: code || tests.data?.data[0].code } }), onSuccess: onDone });
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-2.5">
        <Field label="Order test" id="lab-test">
          <Select id="lab-test" value={code} onChange={(e) => setCode(e.target.value)}>
            {tests.data?.data.map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}
          </Select>
        </Field>
        <Button variant="primary" onClick={() => m.mutate()} disabled={m.isPending || !tests.data}>Place order</Button>
      </div>
      <ErrorAlert error={m.error} />
    </div>
  );
}

function Notes({ id, notes, editable, onDone }: { id: number; notes: string | null; editable: boolean; onDone: () => void }) {
  const [text, setText] = useState(notes ?? '');
  const m = useMutation({ mutationFn: () => api(`/v1/encounters/${id}/notes`, { method: 'PATCH', body: { notes: text } }), onSuccess: onDone });
  return (
    <Card title="Notes">
      {editable ? (
        <>
          <label htmlFor="notes" className="sr-only">Encounter notes</label>
          <textarea id="notes" rows={6} value={text} onChange={(e) => setText(e.target.value)}
            className="w-full resize-y rounded-lg border border-gray-300 p-2.5 text-sm focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-700/20" />
          <ErrorAlert error={m.error} />
          <div><Button onClick={() => m.mutate()} disabled={m.isPending}>{m.isSuccess && !m.isPending ? 'Saved' : 'Save notes'}</Button></div>
        </>
      ) : <p className="whitespace-pre-wrap text-sm text-gray-800">{notes || 'No notes.'}</p>}
    </Card>
  );
}
