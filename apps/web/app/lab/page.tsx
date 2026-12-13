'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { Shell } from '@/components/Shell';
import { Alert, Button, Card, Chip, Empty, ErrorAlert, Field, Input, PageTitle, QueryState, Select, Table } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Order {
  id: number; patient: string; mrn: string; testCode: string; status: string; orderedAt: string;
  test: { name: string; units: string[]; refLow: number; refHigh: number } | null;
}

export default function LabPage() {
  const { session } = useSession();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<number | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['lab-orders'], queryFn: () => api<{ data: Order[] }>('/v1/lab-orders'), enabled: !!session });
  const refresh = () => qc.invalidateQueries({ queryKey: ['lab-orders'] });
  const collect = useMutation({ mutationFn: (id: number) => api(`/v1/lab-orders/${id}/collect`, { method: 'POST' }), onSuccess: refresh });
  const order = q.data?.data.find((o) => o.id === selected) ?? q.data?.data.find((o) => o.status === 'collected');

  return (
    <Shell roles={['lab_tech', 'admin']}>
      <PageTitle title="Lab worklist" sub="Orders waiting for collection or results." />
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[1_1_520px] flex-col gap-4">
          {saved && <Alert kind="success">{saved}</Alert>}
          <ErrorAlert error={collect.error} />
          <QueryState q={q} empty={(d) => d.data.length === 0}>
            {(d) => (
              <Table head={['Order', 'Patient', 'Test', 'Status', '']} widths={[14, 28, 26, 16, 16]}>
                {d.data.map((o) => (
                  <tr key={o.id} className={o.id === order?.id ? 'bg-teal-50/60' : undefined}>
                    <td>LO-{o.id}</td>
                    <td>{o.patient}<div className="text-xs text-gray-600">{o.mrn}</div></td>
                    <td>{o.test?.name ?? o.testCode}<div className="text-xs text-gray-600">{dateTime(o.orderedAt)}</div></td>
                    <td><Chip status={o.status} /></td>
                    <td>
                      {o.status === 'ordered' && <Button className="h-9 px-3 text-[13px]" onClick={() => collect.mutate(o.id)} disabled={collect.isPending}>Collected</Button>}
                      {o.status === 'collected' && <Button className="h-9 px-3 text-[13px]" onClick={() => setSelected(o.id)}>Enter result</Button>}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </QueryState>
        </div>
        <div className="flex min-w-0 flex-[1_1_400px] flex-col gap-6">
          {order && order.status === 'collected' && order.test
            ? <ResultForm key={order.id} order={order} onDone={(msg) => { setSaved(msg); setSelected(null); refresh(); }} />
            : <Card><Empty>Mark a sample collected, then enter its result here.</Empty></Card>}
        </div>
      </div>
    </Shell>
  );
}

function ResultForm({ order, onDone }: { order: Order; onDone: (message: string) => void }) {
  const t = order.test!;
  const m = useMutation({
    mutationFn: (b: { value: number; unit: string }) => api<{ data: { flag: string } }>(`/v1/lab-orders/${order.id}/result`, { method: 'POST', body: b }),
    onSuccess: (r, b) => onDone(`Result saved for LO-${order.id} ${t.name}, ${order.patient}: ${b.value} ${b.unit}, flagged ${r.data.flag}.`),
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    m.mutate({ value: Number(f.value), unit: f.unit, ...(f.note ? { note: f.note } : {}) });
  }
  return (
    <Card title={`Enter result · LO-${order.id} ${t.name}`}>
      <form onSubmit={submit} className="flex flex-col gap-3.5">
        <div className="flex flex-wrap gap-3">
          <Field label={t.name} id="v"><Input id="v" name="value" type="number" step="any" required /></Field>
          <Field label="Unit" id="u">
            <Select id="u" name="unit">{t.units.map((u) => <option key={u}>{u}</option>)}<option value="mg">mg</option></Select>
          </Field>
        </div>
        <p className="text-[13px] text-gray-600">Reference range: {t.refLow} – {t.refHigh} {t.units[0]}</p>
        <Field label="Note" id="n">
          <textarea id="n" name="note" rows={3} className="resize-y rounded-lg border border-gray-300 p-2.5 text-sm" />
        </Field>
        <ErrorAlert error={m.error} />
        <div><Button type="submit" variant="primary" disabled={m.isPending}>Save result</Button></div>
      </form>
    </Card>
  );
}
