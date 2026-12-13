'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Shell } from '@/components/Shell';
import { Alert, Button, Card, Chip, Empty, ErrorAlert, Field, Input, PageTitle, QueryState, Select, Table } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { date, money } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Invoice { id: number; patient: string; mrn: string; status: string; totalCents: number; paidCents: number; createdAt: string }
interface InvoiceDetail extends Omit<Invoice, 'patient' | 'mrn'> {
  patient: { name: string; mrn: string };
  items: { id: number; description: string; amountCents: number }[];
  payments: { id: number; amountCents: number; method: string; createdAt: string }[];
}

export default function BillingPage() {
  const { session } = useSession();
  const [selected, setSelected] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['invoices'], queryFn: () => api<{ data: Invoice[] }>('/v1/invoices'), enabled: !!session });
  const current = selected ?? q.data?.data[0]?.id ?? null;
  return (
    <Shell roles={['billing', 'admin', 'patient']}>
      <PageTitle title={session?.role === 'patient' ? 'Bills' : 'Billing'} />
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[1_1_480px] flex-col gap-4">
          <QueryState q={q} empty={(d) => d.data.length === 0}>
            {(d) => (
              <Table head={['Invoice', 'Patient', 'Amount', 'Status']} widths={[22, 34, 22, 22]}>
                {d.data.map((i) => (
                  <tr key={i.id} className={i.id === current ? 'bg-teal-50/60' : undefined}>
                    <td><button type="button" className="font-medium text-teal-700 hover:underline" onClick={() => setSelected(i.id)}>INV-{3000 + i.id}</button></td>
                    <td>{i.patient}</td>
                    <td>{money(i.totalCents)}</td>
                    <td><Chip status={i.status} /></td>
                  </tr>
                ))}
              </Table>
            )}
          </QueryState>
        </div>
        <div className="flex min-w-0 flex-[1_1_440px] flex-col gap-6">
          {current ? <InvoicePanel id={current} canPay={session?.role === 'billing'} /> : <Card><Empty>No invoice selected.</Empty></Card>}
        </div>
      </div>
    </Shell>
  );
}

function InvoicePanel({ id, canPay }: { id: number; canPay: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['invoice', id], queryFn: () => api<{ data: InvoiceDetail }>(`/v1/invoices/${id}`) });
  const outstanding = q.data ? q.data.data.totalCents - q.data.data.paidCents : 0;
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('card');
  const key = useMemo(() => newKey(), [id, amount, method]); // eslint-disable-line react-hooks/exhaustive-deps
  const pay = useMutation({
    mutationFn: () => api<{ data: { invoice: { status: string } }; meta: { replayed: boolean } }>(`/v1/invoices/${id}/payments`, {
      method: 'POST', headers: { 'idempotency-key': key },
      body: { amountCents: Math.round(Number(amount || outstanding / 100) * 100), method },
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['invoice', id] }); qc.invalidateQueries({ queryKey: ['invoices'] }); setAmount(''); },
  });

  return (
    <Card>
      <QueryState q={q}>
        {({ data: inv }) => (
          <>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold">INV-{3000 + inv.id} · {inv.patient.name}</h2>
              <Chip status={inv.status} />
            </div>
            <Table head={['Item', 'Amount']} widths={[70, 30]}>
              {inv.items.map((it) => <tr key={it.id}><td>{it.description}</td><td className="text-right">{money(it.amountCents)}</td></tr>)}
              <tr><td className="font-semibold">Total</td><td className="text-right font-bold">{money(inv.totalCents)}</td></tr>
              <tr><td className="text-gray-700">Paid</td><td className="text-right">{money(inv.paidCents)}</td></tr>
            </Table>
            {inv.payments.length > 0 && (
              <ul className="flex flex-col gap-1 text-[13px] text-gray-700">
                {inv.payments.map((p) => <li key={p.id}>{date(p.createdAt)} · {money(p.amountCents)} · {p.method.toUpperCase()}</li>)}
              </ul>
            )}
            {canPay && outstanding > 0 && (
              <>
                <div className="flex flex-wrap gap-3">
                  <Field label={`Amount (outstanding ${money(outstanding)})`} id="pa">
                    <Input id="pa" type="number" min="0.01" step="0.01" placeholder={(outstanding / 100).toFixed(2)} value={amount} onChange={(e) => setAmount(e.target.value)} />
                  </Field>
                  <Field label="Method" id="pm">
                    <Select id="pm" value={method} onChange={(e) => setMethod(e.target.value)}><option value="card">Card</option><option value="cash">Cash</option><option value="upi">UPI</option></Select>
                  </Field>
                </div>
                <div><Button variant="primary" onClick={() => pay.mutate()} disabled={pay.isPending}>{pay.isPending ? 'Recording…' : 'Record payment'}</Button></div>
              </>
            )}
            <ErrorAlert error={pay.error} />
            {pay.isSuccess && <Alert kind="success">Payment recorded. Invoice is now {pay.data.data.invoice.status.replace('_', ' ')}.</Alert>}
          </>
        )}
      </QueryState>
    </Card>
  );
}
