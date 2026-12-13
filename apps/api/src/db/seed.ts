import { sql } from 'drizzle-orm';
import { db as defaultDb, pool, type DB } from './client.js';
import * as s from './schema.js';

const TABLES = [
  'agent_runs', 'ai_feedback', 'ai_requests', 'document_chunks', 'notifications', 'audit_logs',
  'consents', 'payments', 'invoice_items', 'invoices', 'lab_results', 'lab_orders', 'prescriptions',
  'diagnoses', 'encounters', 'waitlist', 'appointments', 'provider_schedules', 'care_team',
  'patients', 'users', 'departments',
];

/** Next weekday (Mon-Fri) at least `daysAhead` days from now, at the given UTC hour:minute. */
export function nextWeekday(daysAhead: number, hh: number, mm = 0): Date {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(hh, mm, 0, 0);
  return d;
}
const plusMin = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
const daysAgo = (n: number, hh = 10) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  d.setUTCHours(hh, 0, 0, 0);
  return d;
};

export async function seed(db: DB = defaultDb) {
  await db.execute(sql.raw(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`));

  const [cardio, general, path, admin] = await db.insert(s.departments).values([
    { name: 'Cardiology' }, { name: 'General Medicine' }, { name: 'Pathology' }, { name: 'Administration' },
  ]).returning();

  const u = await db.insert(s.users).values([
    { name: 'Dr. Asha Rao', email: 'asha.rao@medicore.test', role: 'doctor', departmentId: cardio.id },        // 1
    { name: 'Dr. Vikram Shah', email: 'vikram.shah@medicore.test', role: 'doctor', departmentId: general.id }, // 2
    { name: 'Neha Singh', email: 'neha.singh@medicore.test', role: 'receptionist', departmentId: admin.id },   // 3
    { name: 'Ravi Kumar', email: 'ravi.kumar@medicore.test', role: 'nurse', departmentId: cardio.id },         // 4
    { name: 'Imran Shaikh', email: 'imran.shaikh@medicore.test', role: 'lab_tech', departmentId: path.id },    // 5
    { name: 'Priya Menon', email: 'priya.menon@medicore.test', role: 'billing', departmentId: admin.id },      // 6
    { name: 'Admin User', email: 'admin@medicore.test', role: 'admin', departmentId: admin.id },              // 7
    { name: 'John Mathew', email: 'john.mathew@example.test', role: 'patient' },                              // 8
    { name: 'Sara Thomas', email: 'sara.thomas@example.test', role: 'patient' },                              // 9
  ]).returning();
  const [asha, vikram, , ravi, , , , johnUser, saraUser] = u;

  const p = await db.insert(s.patients).values([
    { mrn: 'MC-1001', name: 'John Mathew', dateOfBirth: '1978-03-12', sex: 'male', phone: '+91-90000-01201', email: johnUser.email, userId: johnUser.id, primaryDoctorId: asha.id },
    { mrn: 'MC-1002', name: 'Sara Thomas', dateOfBirth: '1990-07-04', sex: 'female', phone: '+91-90000-01202', email: saraUser.email, userId: saraUser.id, primaryDoctorId: asha.id },
    { mrn: 'MC-1003', name: 'Arjun Patel', dateOfBirth: '1965-01-22', sex: 'male', phone: '+91-90000-01203', primaryDoctorId: asha.id },
    { mrn: 'MC-1004', name: 'Meera Iyer', dateOfBirth: '1983-09-30', sex: 'female', phone: '+91-90000-01204', primaryDoctorId: vikram.id },
    { mrn: 'MC-1005', name: 'Kabir Das', dateOfBirth: '2001-11-17', sex: 'male', phone: '+91-90000-01205', primaryDoctorId: vikram.id },
    { mrn: 'MC-1006', name: 'Lina George', dateOfBirth: '1972-05-08', sex: 'female', phone: '+91-90000-01206', primaryDoctorId: vikram.id },
  ]).returning();
  const [john, sara, arjun, meera, kabir, lina] = p;

  await db.insert(s.careTeam).values([
    { patientId: john.id, userId: ravi.id }, { patientId: sara.id, userId: ravi.id },
  ]);

  const consentRows = p.flatMap((pt) => (['treatment', 'data_sharing', 'ai_processing'] as const).map((scope) => ({
    patientId: pt.id, scope,
    // Lina has revoked treatment-record access; Kabir has not agreed to AI processing.
    status: (pt.id === lina.id && scope === 'treatment') || (pt.id === kabir.id && scope === 'ai_processing')
      ? 'revoked' as const : 'granted' as const,
  })));
  await db.insert(s.consents).values(consentRows);

  await db.insert(s.providerSchedules).values(
    [asha, vikram].flatMap((d) => [1, 2, 3, 4, 5].map((weekday) => ({
      doctorId: d.id, weekday, startTime: '09:00', endTime: '13:00', slotMinutes: 30,
    }))),
  );

  // Past visits with clinical records
  const pastAppts = await db.insert(s.appointments).values([
    { patientId: john.id, doctorId: asha.id, startsAt: daysAgo(14, 9), endsAt: plusMin(daysAgo(14, 9), 30), status: 'completed', reason: 'Chest pain on exertion', createdAt: daysAgo(18, 9) },
    { patientId: sara.id, doctorId: asha.id, startsAt: daysAgo(10, 10), endsAt: plusMin(daysAgo(10, 10), 30), status: 'completed', reason: 'Palpitations', createdAt: daysAgo(12, 10) },
    { patientId: meera.id, doctorId: vikram.id, startsAt: daysAgo(7, 11), endsAt: plusMin(daysAgo(7, 11), 30), status: 'completed', reason: 'Fever and cough', createdAt: daysAgo(8, 11) },
    { patientId: arjun.id, doctorId: asha.id, startsAt: daysAgo(3, 9), endsAt: plusMin(daysAgo(3, 9), 30), status: 'no_show', reason: 'ECG review', createdAt: daysAgo(6, 9) },
  ]).returning();

  const enc = await db.insert(s.encounters).values([
    { patientId: john.id, doctorId: asha.id, appointmentId: pastAppts[0].id, status: 'completed', reason: 'Chest pain on exertion',
      notes: 'Patient reports chest tightness when climbing stairs for 3 weeks. No pain at rest. BP 142/90. ECG shows normal sinus rhythm. Plan: lipid panel, start statin, review in 2 weeks.',
      startedAt: plusMin(daysAgo(14, 9), 12), endedAt: plusMin(daysAgo(14, 9), 37), createdAt: plusMin(daysAgo(14, 9), 12) },
    { patientId: sara.id, doctorId: asha.id, appointmentId: pastAppts[1].id, status: 'completed', reason: 'Palpitations',
      notes: 'Intermittent palpitations after coffee. Heart rate 88, regular. Advised to reduce caffeine. CBC ordered to rule out anaemia.',
      startedAt: plusMin(daysAgo(10, 10), 18), endedAt: plusMin(daysAgo(10, 10), 38), createdAt: plusMin(daysAgo(10, 10), 18) },
    { patientId: meera.id, doctorId: vikram.id, appointmentId: pastAppts[2].id, status: 'completed', reason: 'Fever and cough',
      notes: 'Fever 38.4C for 2 days with dry cough. Chest clear. Likely viral. Paracetamol as needed, fluids, return if worse.',
      startedAt: plusMin(daysAgo(7, 11), 6), endedAt: plusMin(daysAgo(7, 11), 21), createdAt: plusMin(daysAgo(7, 11), 6) },
  ]).returning();

  await db.insert(s.diagnoses).values([
    { encounterId: enc[0].id, code: 'I20.9', description: 'Angina pectoris, unspecified' },
    { encounterId: enc[0].id, code: 'E78.5', description: 'Hyperlipidaemia, unspecified' },
    { encounterId: enc[1].id, code: 'R00.2', description: 'Palpitations' },
    { encounterId: enc[2].id, code: 'J06.9', description: 'Acute upper respiratory infection' },
  ]);

  await db.insert(s.prescriptions).values([
    { encounterId: enc[0].id, patientId: john.id, medication: 'Atorvastatin', dose: '20 mg', frequency: 'Once nightly', status: 'active', prescribedBy: asha.id },
    { encounterId: enc[0].id, patientId: john.id, medication: 'Aspirin', dose: '75 mg', frequency: 'Once daily', status: 'draft', prescribedBy: asha.id },
    { encounterId: enc[2].id, patientId: meera.id, medication: 'Paracetamol', dose: '500 mg', frequency: 'Up to 4 times daily', status: 'completed', prescribedBy: vikram.id },
  ]);

  const labs = await db.insert(s.labOrders).values([
    { encounterId: enc[0].id, patientId: john.id, testCode: 'LIPID', status: 'resulted', orderedBy: asha.id, orderedAt: daysAgo(14, 9), collectedAt: daysAgo(14, 11), resultedAt: daysAgo(13, 9) },
    { encounterId: enc[0].id, patientId: john.id, testCode: 'HBA1C', status: 'resulted', orderedBy: asha.id, orderedAt: daysAgo(14, 9), collectedAt: daysAgo(14, 11), resultedAt: daysAgo(13, 15) },
    { encounterId: enc[1].id, patientId: sara.id, testCode: 'CBC', status: 'resulted', orderedBy: asha.id, orderedAt: daysAgo(10, 10), collectedAt: daysAgo(10, 12), resultedAt: daysAgo(10, 18) },
    { encounterId: enc[0].id, patientId: john.id, testCode: 'TROP', status: 'ordered', orderedBy: asha.id, orderedAt: daysAgo(1, 9) },
    { encounterId: enc[1].id, patientId: sara.id, testCode: 'TSH', status: 'collected', orderedBy: asha.id, orderedAt: daysAgo(2, 10), collectedAt: daysAgo(2, 12) },
  ]).returning();

  await db.insert(s.labResults).values([
    { labOrderId: labs[0].id, value: '162', unit: 'mg/dL', refLow: '0', refHigh: '130', flag: 'high', enteredBy: u[4].id, note: 'LDL cholesterol' },
    { labOrderId: labs[1].id, value: '6.1', unit: '%', refLow: '4', refHigh: '6.4', flag: 'normal', enteredBy: u[4].id },
    { labOrderId: labs[2].id, value: '13.2', unit: 'g/dL', refLow: '12', refHigh: '15.5', flag: 'normal', enteredBy: u[4].id, note: 'Haemoglobin' },
  ]);

  const inv = await db.insert(s.invoices).values([
    { patientId: john.id, encounterId: enc[0].id, status: 'unpaid', totalCents: 245000 },
    { patientId: sara.id, encounterId: enc[1].id, status: 'paid', totalCents: 120000, paidCents: 120000 },
    { patientId: meera.id, encounterId: enc[2].id, status: 'partially_paid', totalCents: 59000, paidCents: 30000 },
  ]).returning();
  await db.insert(s.invoiceItems).values([
    { invoiceId: inv[0].id, description: 'Consultation - Cardiology', amountCents: 80000 },
    { invoiceId: inv[0].id, description: 'Lipid panel', amountCents: 65000 },
    { invoiceId: inv[0].id, description: 'ECG', amountCents: 100000 },
    { invoiceId: inv[1].id, description: 'Consultation - Cardiology', amountCents: 80000 },
    { invoiceId: inv[1].id, description: 'CBC', amountCents: 40000 },
    { invoiceId: inv[2].id, description: 'Consultation - General Medicine', amountCents: 59000 },
  ]);
  await db.insert(s.payments).values([
    { invoiceId: inv[1].id, amountCents: 120000, method: 'card', idempotencyKey: 'seed-pay-1', recordedBy: u[5].id },
    { invoiceId: inv[2].id, amountCents: 30000, method: 'cash', idempotencyKey: 'seed-pay-2', recordedBy: u[5].id },
  ]);

  // Upcoming bookings
  const tomorrow9 = nextWeekday(1, 9);
  await db.insert(s.appointments).values([
    { patientId: sara.id, doctorId: asha.id, startsAt: tomorrow9, endsAt: plusMin(tomorrow9, 30), status: 'booked', reason: 'Check-up' },
    { patientId: arjun.id, doctorId: asha.id, startsAt: plusMin(tomorrow9, 30), endsAt: plusMin(tomorrow9, 60), status: 'booked', reason: 'ECG review' },
    { patientId: meera.id, doctorId: vikram.id, startsAt: plusMin(tomorrow9, 60), endsAt: plusMin(tomorrow9, 90), status: 'booked', reason: 'Follow-up' },
  ]);
  await db.insert(s.waitlist).values([
    { patientId: kabir.id, doctorId: asha.id, preferredDate: tomorrow9.toISOString().slice(0, 10) },
  ]);

  return { users: u, patients: p, encounters: enc, labOrders: labs, invoices: inv };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await seed();
  console.log('seeded synthetic data');
  await pool.end();
}
