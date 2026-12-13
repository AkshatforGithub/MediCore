import { and, eq } from 'drizzle-orm';
import type { DB } from '../../db/client.js';
import { invoices, payments } from '../../db/schema.js';
import { conflict, notFound } from '../../lib/errors.js';

export interface PaymentInput { invoiceId: number; amountCents: number; method: string; idempotencyKey: string; recordedBy: number }

/**
 * Records a payment once per idempotency key. The invoice row is locked so concurrent
 * payments cannot overpay it; a replayed key returns the original payment unchanged.
 */
export async function recordPayment(db: DB, input: PaymentInput) {
  const replay = async () => {
    const [existing] = await db.select().from(payments).where(eq(payments.idempotencyKey, input.idempotencyKey));
    if (!existing) return null;
    if (existing.invoiceId !== input.invoiceId || existing.amountCents !== input.amountCents) {
      throw conflict('IDEMPOTENCY_KEY_REUSED', 'This idempotency key was already used for a different payment');
    }
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, input.invoiceId));
    return { payment: existing, invoice: inv, replayed: true };
  };

  const first = await replay();
  if (first) return first;

  try {
    return await db.transaction(async (tx) => {
      const [inv] = await tx.select().from(invoices).where(eq(invoices.id, input.invoiceId)).for('update');
      if (!inv) throw notFound('Invoice');
      if (inv.status === 'void') throw conflict('INVOICE_VOID', 'This invoice has been voided');
      const outstanding = inv.totalCents - inv.paidCents;
      if (outstanding <= 0) throw conflict('INVOICE_PAID', 'This invoice is already fully paid');
      if (input.amountCents > outstanding) {
        throw conflict('OVERPAYMENT', `Amount exceeds the outstanding balance of ${(outstanding / 100).toFixed(2)}`, { outstandingCents: outstanding });
      }
      const [payment] = await tx.insert(payments).values(input).returning();
      const paidCents = inv.paidCents + input.amountCents;
      const [invoice] = await tx.update(invoices).set({
        paidCents, status: paidCents >= inv.totalCents ? 'paid' : 'partially_paid',
      }).where(and(eq(invoices.id, inv.id))).returning();
      return { payment, invoice, replayed: false };
    });
  } catch (err) {
    // Same key submitted twice at once: the loser of the race returns the winner's payment.
    if (JSON.stringify(err).includes('payments_idempotency_key_unique')) {
      const again = await replay();
      if (again) return again;
    }
    throw err;
  }
}
