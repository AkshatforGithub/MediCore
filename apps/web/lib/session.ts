'use client';
import { useSyncExternalStore } from 'react';

export type Role = 'patient' | 'receptionist' | 'doctor' | 'nurse' | 'lab_tech' | 'billing' | 'admin';
export interface Session { id: number; name: string; role: Role; patientId: number | null }

const KEY = 'medicore.session';
const listeners = new Set<() => void>();
let cached: { raw: string | null; value: Session | null } = { raw: null, value: null };

export function getSession(): Session | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(KEY);
  if (raw !== cached.raw) cached = { raw, value: raw ? (JSON.parse(raw) as Session) : null };
  return cached.value;
}

export function setSession(s: Session | null) {
  if (s) window.localStorage.setItem(KEY, JSON.stringify(s));
  else window.localStorage.removeItem(KEY);
  listeners.forEach((l) => l());
}

export function useSession(): { session: Session | null; ready: boolean } {
  const session = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    getSession,
    () => null,
  );
  const ready = useSyncExternalStore(() => () => {}, () => true, () => false);
  return { session, ready };
}

export const ROLE_LABEL: Record<Role, string> = {
  patient: 'Patient', receptionist: 'Receptionist', doctor: 'Doctor', nurse: 'Nurse',
  lab_tech: 'Lab technician', billing: 'Billing officer', admin: 'Administrator',
};

export const NAV: Record<Role, { href: string; label: string }[]> = {
  doctor: [{ href: '/patients', label: 'Patients' }, { href: '/appointments', label: 'Appointments' }, { href: '/encounters', label: 'Encounters' }, { href: '/assistant', label: 'Assistant' }],
  nurse: [{ href: '/patients', label: 'Patients' }, { href: '/appointments', label: 'Appointments' }, { href: '/encounters', label: 'Encounters' }],
  receptionist: [{ href: '/patients', label: 'Patients' }, { href: '/appointments', label: 'Appointments' }],
  lab_tech: [{ href: '/lab', label: 'Lab' }],
  billing: [{ href: '/billing', label: 'Billing' }],
  admin: [{ href: '/patients', label: 'Patients' }, { href: '/appointments', label: 'Appointments' }, { href: '/billing', label: 'Billing' }, { href: '/admin', label: 'Admin' }],
  patient: [{ href: '/patients', label: 'My record' }, { href: '/appointments', label: 'Appointments' }, { href: '/billing', label: 'Bills' }],
};
