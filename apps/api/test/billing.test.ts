import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { invoices, payments } from '../src/db/schema.js';
import { as, db, P, reset, U } from './helpers.js';

beforeEach(reset);

const johnInvoice = async () => (await db.select().from(invoices).where(eq(invoices.patientId, P.john)))[0];
const pay = (id: number, body: object, key?: string) => {
  const r = as(U.priya).post(`/v1/invoices/${id}/payments`);
  if (key) r.set('idempotency-key', key);
  return r.send(body);
};

describe('payments', () => {
  it('requires an idempotency key', async () => {
    const inv = await johnInvoice();
    expect((await pay(inv.id, { amountCents: 1000, method: 'card' })).status).toBe(400);
  });

  it('records a payment once even when the request is repeated', async () => {
    const inv = await johnInvoice();
    const first = await pay(inv.id, { amountCents: 100000, method: 'card' }, 'pay-key-00001');
    const second = await pay(inv.id, { amountCents: 100000, method: 'card' }, 'pay-key-00001');
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.meta.replayed).toBe(true);
    const rows = await db.select().from(payments).where(eq(payments.invoiceId, inv.id));
    expect(rows).toHaveLength(1);
    expect((await johnInvoice()).paidCents).toBe(100000);
  });

  it('stores one payment when the same key arrives twice at once', async () => {
    const inv = await johnInvoice();
    const results = await Promise.all([1, 2, 3].map(() => pay(inv.id, { amountCents: 5000, method: 'upi' }, 'pay-key-race1')));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const rows = await db.select().from(payments).where(eq(payments.invoiceId, inv.id));
    expect(rows).toHaveLength(1);
  });

  it('never lets concurrent payments overpay an invoice', async () => {
    const inv = await johnInvoice();
    const results = await Promise.all([1, 2].map((i) => pay(inv.id, { amountCents: 200000, method: 'card' }, `pay-key-over${i}`)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await johnInvoice()).paidCents).toBe(200000);
  });

  it('marks the invoice paid when the balance is cleared', async () => {
    const inv = await johnInvoice();
    const res = await pay(inv.id, { amountCents: inv.totalCents, method: 'cash' }, 'pay-key-full1');
    expect(res.body.data.invoice.status).toBe('paid');
    const again = await pay(inv.id, { amountCents: 100, method: 'cash' }, 'pay-key-full2');
    expect(again.body.error.code).toBe('INVOICE_PAID');
  });

  it('rejects overpayment and bad amounts', async () => {
    const inv = await johnInvoice();
    expect((await pay(inv.id, { amountCents: inv.totalCents + 1, method: 'card' }, 'pay-key-big01')).body.error.code).toBe('OVERPAYMENT');
    expect((await pay(inv.id, { amountCents: -5, method: 'card' }, 'pay-key-neg01')).status).toBe(400);
  });

  it('keeps billing to billing staff and the patient', async () => {
    const inv = await johnInvoice();
    expect((await as(U.asha).get(`/v1/invoices/${inv.id}`)).status).toBe(403);
    expect((await as(U.john).get(`/v1/invoices/${inv.id}`)).status).toBe(200);
    expect((await as(U.sara).get(`/v1/invoices/${inv.id}`)).status).toBe(403);
    expect((await as(U.asha).post(`/v1/invoices/${inv.id}/payments`).set('idempotency-key', 'pay-key-doc01').send({ amountCents: 100, method: 'cash' })).status).toBe(403);
  });
});

describe('invoices', () => {
  it('creates an invoice with its total', async () => {
    const res = await as(U.priya).post('/v1/invoices').send({ patientId: P.arjun, items: [{ description: 'ECG', amountCents: 100000 }, { description: 'Consultation', amountCents: 80000 }] });
    expect(res.status).toBe(201);
    expect(res.body.data.totalCents).toBe(180000);
  });
});
