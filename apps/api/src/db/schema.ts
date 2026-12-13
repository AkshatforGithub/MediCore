import {
  pgTable, pgEnum, serial, integer, text, varchar, date, timestamp, numeric,
  jsonb, uniqueIndex, index, primaryKey, vector, boolean,
} from 'drizzle-orm/pg-core';

export const roleEnum = pgEnum('role', [
  'patient', 'receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin',
]);
export const appointmentStatus = pgEnum('appointment_status', [
  'booked', 'checked_in', 'completed', 'cancelled', 'no_show',
]);
export const waitlistStatus = pgEnum('waitlist_status', ['waiting', 'booked', 'removed']);
export const encounterStatus = pgEnum('encounter_status', ['scheduled', 'in_progress', 'completed']);
export const prescriptionStatus = pgEnum('prescription_status', ['draft', 'active', 'completed', 'cancelled']);
export const labOrderStatus = pgEnum('lab_order_status', ['ordered', 'collected', 'resulted', 'cancelled']);
export const invoiceStatus = pgEnum('invoice_status', ['unpaid', 'partially_paid', 'paid', 'void']);
export const consentScope = pgEnum('consent_scope', ['treatment', 'data_sharing', 'ai_processing']);
export const consentStatus = pgEnum('consent_status', ['granted', 'revoked']);
export const auditOutcome = pgEnum('audit_outcome', ['allowed', 'denied']);
export const notificationStatus = pgEnum('notification_status', ['pending', 'sent', 'failed']);

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const departments = pgTable('departments', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 120 }).notNull().unique(),
});

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 120 }).notNull(),
  email: varchar('email', { length: 200 }).notNull().unique(),
  role: roleEnum('role').notNull(),
  departmentId: integer('department_id').references(() => departments.id),
  active: boolean('active').notNull().default(true),
});

export const patients = pgTable('patients', {
  id: serial('id').primaryKey(),
  userId: integer('user_id').references(() => users.id).unique(),
  mrn: varchar('mrn', { length: 20 }).notNull().unique(),
  name: varchar('name', { length: 120 }).notNull(),
  dateOfBirth: date('date_of_birth').notNull(),
  sex: varchar('sex', { length: 10 }),
  phone: varchar('phone', { length: 30 }),
  email: varchar('email', { length: 200 }),
  primaryDoctorId: integer('primary_doctor_id').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('patients_name_idx').on(t.name)]);

export const careTeam = pgTable('care_team', {
  patientId: integer('patient_id').notNull().references(() => patients.id),
  userId: integer('user_id').notNull().references(() => users.id),
}, (t) => [primaryKey({ columns: [t.patientId, t.userId] })]);

export const providerSchedules = pgTable('provider_schedules', {
  id: serial('id').primaryKey(),
  doctorId: integer('doctor_id').notNull().references(() => users.id),
  weekday: integer('weekday').notNull(), // 0 = Sunday
  startTime: varchar('start_time', { length: 5 }).notNull(), // HH:MM, UTC
  endTime: varchar('end_time', { length: 5 }).notNull(),
  slotMinutes: integer('slot_minutes').notNull().default(30),
}, (t) => [index('schedules_doctor_idx').on(t.doctorId)]);

export const appointments = pgTable('appointments', {
  id: serial('id').primaryKey(),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  doctorId: integer('doctor_id').notNull().references(() => users.id),
  startsAt: ts('starts_at').notNull(),
  endsAt: ts('ends_at').notNull(),
  status: appointmentStatus('status').notNull().default('booked'),
  reason: varchar('reason', { length: 300 }),
  idempotencyKey: varchar('idempotency_key', { length: 100 }).unique(),
  createdBy: integer('created_by').references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  index('appointments_doctor_time_idx').on(t.doctorId, t.startsAt),
  index('appointments_patient_idx').on(t.patientId),
]);

export const waitlist = pgTable('waitlist', {
  id: serial('id').primaryKey(),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  doctorId: integer('doctor_id').notNull().references(() => users.id),
  preferredDate: date('preferred_date').notNull(),
  status: waitlistStatus('status').notNull().default('waiting'),
  appointmentId: integer('appointment_id').references(() => appointments.id),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('waitlist_doctor_idx').on(t.doctorId, t.status)]);

export const encounters = pgTable('encounters', {
  id: serial('id').primaryKey(),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  doctorId: integer('doctor_id').notNull().references(() => users.id),
  appointmentId: integer('appointment_id').references(() => appointments.id).unique(),
  status: encounterStatus('status').notNull().default('scheduled'),
  reason: varchar('reason', { length: 300 }),
  notes: text('notes'),
  startedAt: ts('started_at'),
  endedAt: ts('ended_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('encounters_patient_idx').on(t.patientId)]);

export const diagnoses = pgTable('diagnoses', {
  id: serial('id').primaryKey(),
  encounterId: integer('encounter_id').notNull().references(() => encounters.id),
  code: varchar('code', { length: 20 }).notNull(),
  description: varchar('description', { length: 300 }).notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const prescriptions = pgTable('prescriptions', {
  id: serial('id').primaryKey(),
  encounterId: integer('encounter_id').notNull().references(() => encounters.id),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  medication: varchar('medication', { length: 120 }).notNull(),
  dose: varchar('dose', { length: 60 }).notNull(),
  frequency: varchar('frequency', { length: 60 }).notNull(),
  status: prescriptionStatus('status').notNull().default('draft'),
  prescribedBy: integer('prescribed_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('prescriptions_patient_idx').on(t.patientId)]);

export const labOrders = pgTable('lab_orders', {
  id: serial('id').primaryKey(),
  encounterId: integer('encounter_id').notNull().references(() => encounters.id),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  testCode: varchar('test_code', { length: 30 }).notNull(),
  status: labOrderStatus('status').notNull().default('ordered'),
  orderedBy: integer('ordered_by').notNull().references(() => users.id),
  orderedAt: ts('ordered_at').notNull().defaultNow(),
  collectedAt: ts('collected_at'),
  resultedAt: ts('resulted_at'),
}, (t) => [index('lab_orders_status_idx').on(t.status), index('lab_orders_patient_idx').on(t.patientId)]);

export const labResults = pgTable('lab_results', {
  id: serial('id').primaryKey(),
  labOrderId: integer('lab_order_id').notNull().references(() => labOrders.id).unique(),
  value: numeric('value', { precision: 12, scale: 3 }).notNull(),
  unit: varchar('unit', { length: 20 }).notNull(),
  refLow: numeric('ref_low', { precision: 12, scale: 3 }),
  refHigh: numeric('ref_high', { precision: 12, scale: 3 }),
  flag: varchar('flag', { length: 10 }).notNull(), // normal | low | high
  note: text('note'),
  enteredBy: integer('entered_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const invoices = pgTable('invoices', {
  id: serial('id').primaryKey(),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  encounterId: integer('encounter_id').references(() => encounters.id),
  status: invoiceStatus('status').notNull().default('unpaid'),
  totalCents: integer('total_cents').notNull().default(0),
  paidCents: integer('paid_cents').notNull().default(0),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [index('invoices_patient_idx').on(t.patientId)]);

export const invoiceItems = pgTable('invoice_items', {
  id: serial('id').primaryKey(),
  invoiceId: integer('invoice_id').notNull().references(() => invoices.id),
  description: varchar('description', { length: 200 }).notNull(),
  amountCents: integer('amount_cents').notNull(),
});

export const payments = pgTable('payments', {
  id: serial('id').primaryKey(),
  invoiceId: integer('invoice_id').notNull().references(() => invoices.id),
  amountCents: integer('amount_cents').notNull(),
  method: varchar('method', { length: 20 }).notNull(),
  idempotencyKey: varchar('idempotency_key', { length: 100 }).notNull().unique(),
  recordedBy: integer('recorded_by').notNull().references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const consents = pgTable('consents', {
  id: serial('id').primaryKey(),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  scope: consentScope('scope').notNull(),
  status: consentStatus('status').notNull(),
  updatedBy: integer('updated_by').references(() => users.id),
  updatedAt: ts('updated_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('consents_patient_scope_uq').on(t.patientId, t.scope)]);

export const auditLogs = pgTable('audit_logs', {
  id: serial('id').primaryKey(),
  at: ts('at').notNull().defaultNow(),
  actorId: integer('actor_id'),
  actorRole: varchar('actor_role', { length: 20 }),
  action: varchar('action', { length: 60 }).notNull(),
  resourceType: varchar('resource_type', { length: 40 }).notNull(),
  resourceId: varchar('resource_id', { length: 40 }),
  patientId: integer('patient_id'),
  outcome: auditOutcome('outcome').notNull(),
  requestId: varchar('request_id', { length: 64 }),
  detail: jsonb('detail'),
}, (t) => [index('audit_at_idx').on(t.at), index('audit_patient_idx').on(t.patientId)]);

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  channel: varchar('channel', { length: 10 }).notNull(), // email | sms
  recipient: varchar('recipient', { length: 200 }).notNull(),
  template: varchar('template', { length: 60 }).notNull(),
  payload: jsonb('payload').notNull(),
  dedupeKey: varchar('dedupe_key', { length: 120 }).notNull().unique(),
  status: notificationStatus('status').notNull().default('pending'),
  attempts: integer('attempts').notNull().default(0),
  lastError: text('last_error'),
  createdAt: ts('created_at').notNull().defaultNow(),
  sentAt: ts('sent_at'),
}, (t) => [index('notifications_status_idx').on(t.status)]);

export const documentChunks = pgTable('document_chunks', {
  id: serial('id').primaryKey(),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  sourceType: varchar('source_type', { length: 30 }).notNull(),
  sourceId: integer('source_id').notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  content: text('content').notNull(),
  contentHash: varchar('content_hash', { length: 64 }).notNull(),
  embedding: vector('embedding', { dimensions: 256 }).notNull(),
  embedVersion: varchar('embed_version', { length: 30 }).notNull(),
  accessScope: varchar('access_scope', { length: 20 }).notNull().default('clinical'),
  deletedAt: ts('deleted_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('chunks_source_uq').on(t.sourceType, t.sourceId, t.chunkIndex, t.embedVersion),
  index('chunks_patient_idx').on(t.patientId),
]);

export const aiRequests = pgTable('ai_requests', {
  id: serial('id').primaryKey(),
  correlationId: varchar('correlation_id', { length: 64 }).notNull().unique(),
  actorId: integer('actor_id'),
  feature: varchar('feature', { length: 40 }).notNull(),
  promptVersion: varchar('prompt_version', { length: 40 }),
  provider: varchar('provider', { length: 30 }),
  model: varchar('model', { length: 80 }),
  latencyMs: integer('latency_ms'),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  outcome: varchar('outcome', { length: 20 }).notNull(),
  errorCode: varchar('error_code', { length: 40 }),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const aiFeedback = pgTable('ai_feedback', {
  id: serial('id').primaryKey(),
  correlationId: varchar('correlation_id', { length: 64 }).notNull(),
  actorId: integer('actor_id').notNull(),
  helpful: boolean('helpful').notNull(),
  comment: text('comment'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const agentRuns = pgTable('agent_runs', {
  id: serial('id').primaryKey(),
  actorId: integer('actor_id').notNull(),
  patientId: integer('patient_id').notNull().references(() => patients.id),
  goal: varchar('goal', { length: 60 }).notNull(),
  status: varchar('status', { length: 30 }).notNull(),
  step: integer('step').notNull().default(0),
  state: jsonb('state').notNull(),
  proposal: jsonb('proposal'),
  approvedBy: integer('approved_by'),
  approvedAt: ts('approved_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
