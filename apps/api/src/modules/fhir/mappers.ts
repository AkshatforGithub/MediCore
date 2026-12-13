import type { appointments, encounters, labOrders, labResults, patients } from '../../db/schema.js';
import { LAB_TESTS } from '../labs/catalog.js';

type Patient = typeof patients.$inferSelect;
type Appointment = typeof appointments.$inferSelect;
type Encounter = typeof encounters.$inferSelect;
type LabOrder = typeof labOrders.$inferSelect;
type LabResult = typeof labResults.$inferSelect;

const SYSTEM = 'urn:medicore';

export function toFhirPatient(p: Patient) {
  const [given, ...rest] = p.name.split(' ');
  return {
    resourceType: 'Patient',
    id: String(p.id),
    identifier: [{ system: `${SYSTEM}:mrn`, value: p.mrn }],
    name: [{ use: 'official', text: p.name, family: rest.join(' ') || given, given: rest.length ? [given] : [] }],
    gender: p.sex === 'male' || p.sex === 'female' ? p.sex : p.sex ? 'other' : 'unknown',
    birthDate: p.dateOfBirth,
    telecom: [
      ...(p.phone ? [{ system: 'phone', value: p.phone }] : []),
      ...(p.email ? [{ system: 'email', value: p.email }] : []),
    ],
  };
}

const APPT_STATUS: Record<Appointment['status'], string> = {
  booked: 'booked', checked_in: 'checked-in', completed: 'fulfilled', cancelled: 'cancelled', no_show: 'noshow',
};

export function toFhirAppointment(a: Appointment) {
  return {
    resourceType: 'Appointment',
    id: String(a.id),
    status: APPT_STATUS[a.status],
    description: a.reason ?? undefined,
    start: a.startsAt.toISOString(),
    end: a.endsAt.toISOString(),
    participant: [
      { actor: { reference: `Patient/${a.patientId}` }, status: 'accepted' },
      { actor: { reference: `Practitioner/${a.doctorId}` }, status: 'accepted' },
    ],
  };
}

const ENC_STATUS: Record<Encounter['status'], string> = { scheduled: 'planned', in_progress: 'in-progress', completed: 'finished' };

export function toFhirEncounter(e: Encounter) {
  return {
    resourceType: 'Encounter',
    id: String(e.id),
    status: ENC_STATUS[e.status],
    class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
    subject: { reference: `Patient/${e.patientId}` },
    participant: [{ individual: { reference: `Practitioner/${e.doctorId}` } }],
    ...(e.appointmentId ? { appointment: [{ reference: `Appointment/${e.appointmentId}` }] } : {}),
    reasonCode: e.reason ? [{ text: e.reason }] : undefined,
    period: { start: e.startedAt?.toISOString(), end: e.endedAt?.toISOString() },
  };
}

export function toFhirObservation(o: LabOrder, r: LabResult) {
  const test = LAB_TESTS[o.testCode];
  return {
    resourceType: 'Observation',
    id: String(r.id),
    status: 'final',
    category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory' }] }],
    code: { coding: [{ system: `${SYSTEM}:lab-test`, code: o.testCode, display: test?.name }], text: test?.name },
    subject: { reference: `Patient/${o.patientId}` },
    ...(o.encounterId ? { encounter: { reference: `Encounter/${o.encounterId}` } } : {}),
    effectiveDateTime: (o.collectedAt ?? o.orderedAt).toISOString(),
    issued: r.createdAt.toISOString(),
    valueQuantity: { value: Number(r.value), unit: r.unit },
    interpretation: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', code: r.flag === 'high' ? 'H' : r.flag === 'low' ? 'L' : 'N' }] }],
    referenceRange: [{ low: { value: Number(r.refLow), unit: r.unit }, high: { value: Number(r.refHigh), unit: r.unit } }],
  };
}
