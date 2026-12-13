'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { z } from 'zod';
import { Shell } from '@/components/Shell';
import { Alert, Button, Card, Chip, Empty, ErrorAlert, Field, Input, PageTitle, QueryState, Select, Table } from '@/components/ui';
import { api } from '@/lib/api';
import { date, label } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Patient { id: number; mrn: string; name: string; dateOfBirth: string; sex: string | null; phone: string | null; email: string | null; primaryDoctor: string | null }
interface Consent { scope: string; status: 'granted' | 'revoked' }
interface RecordData {
  encounters: { id: number; status: string; reason: string | null; createdAt: string; doctor: string }[];
  prescriptions: { id: number; medication: string; dose: string; frequency: string; status: string }[];
  labs: { id: number; testCode: string; status: string; value: string | null; unit: string | null; flag: string | null }[];
  diagnoses: { id: number; code: string; description: string }[];
}

export default function PatientsPage() {
  const { session } = useSession();
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [registering, setRegistering] = useState(false);
  const list = useQuery({
    queryKey: ['patients', q],
    queryFn: () => api<{ data: Patient[] }>(`/v1/patients?pageSize=50${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    enabled: !!session,
  });
  const current = selected ?? (session?.role === 'patient' ? session.patientId : null) ?? list.data?.data[0]?.id ?? null;
  const canRegister = session?.role === 'receptionist' || session?.role === 'admin';

  return (
    <Shell>
      <PageTitle title={session?.role === 'patient' ? 'My record' : 'Patients'}
        sub={session?.role === 'doctor' || session?.role === 'nurse' ? 'Only patients under your care are listed.' : undefined} />
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[1_1_520px] flex-col gap-4">
          {session?.role !== 'patient' && (
            <div className="flex flex-wrap gap-2.5">
              <label htmlFor="q" className="sr-only">Search patients</label>
              <Input id="q" placeholder="Search by name or MRN" value={q} onChange={(e) => setQ(e.target.value)} className="flex-[1_1_200px]" />
              {canRegister && <Button variant="primary" onClick={() => setRegistering((v) => !v)}>{registering ? 'Close' : 'Register patient'}</Button>}
            </div>
          )}
          {registering && <RegisterForm onDone={(id) => { setRegistering(false); setSelected(id); }} />}
          <QueryState q={list} empty={(d) => d.data.length === 0}>
            {(d) => (
              <Table head={['MRN', 'Name', 'Date of birth', 'Doctor']} widths={[18, 32, 24, 26]}>
                {d.data.map((p) => (
                  <tr key={p.id} className={p.id === current ? 'bg-teal-50/60' : undefined}>
                    <td>{p.mrn}</td>
                    <td><button type="button" className="font-medium text-teal-700 hover:underline" onClick={() => setSelected(p.id)}>{p.name}</button></td>
                    <td>{date(p.dateOfBirth)}</td>
                    <td>{p.primaryDoctor ?? '—'}</td>
                  </tr>
                ))}
              </Table>
            )}
          </QueryState>
        </div>
        <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-6">
          {current ? <PatientDetail id={current} /> : <Card><Empty>Select a patient.</Empty></Card>}
        </div>
      </div>
    </Shell>
  );
}

function PatientDetail({ id }: { id: number }) {
  const { session } = useSession();
  const qc = useQueryClient();
  const router = useRouter();
  const role = session!.role;
  const clinical = ['doctor', 'nurse', 'admin', 'patient'].includes(role);
  const patient = useQuery({ queryKey: ['patient', id], queryFn: () => api<{ data: Patient }>(`/v1/patients/${id}`) });
  const consents = useQuery({ queryKey: ['consents', id], queryFn: () => api<{ data: Consent[] }>(`/v1/patients/${id}/consents`) });
  const record = useQuery({ queryKey: ['record', id], queryFn: () => api<{ data: RecordData }>(`/v1/patients/${id}/record`), enabled: clinical });

  const setConsent = useMutation({
    mutationFn: (v: { scope: string; status: string }) => api(`/v1/patients/${id}/consents/${v.scope}`, { method: 'PUT', body: { status: v.status } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['consents', id] }); qc.invalidateQueries({ queryKey: ['record', id] }); },
  });
  const openEncounter = useMutation({
    mutationFn: () => api<{ data: { id: number } }>('/v1/encounters', { method: 'POST', body: { patientId: id, reason: 'Consultation' } }),
    onSuccess: (r) => router.push(`/encounters/${r.data.id}`),
  });

  const treatment = consents.data?.data.find((c) => c.scope === 'treatment');
  const mayChangeConsent = role === 'receptionist' || role === 'admin' || (role === 'patient' && session!.patientId === id);

  return (
    <Card>
      <QueryState q={patient}>
        {({ data: p }) => (
          <>
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold">{p.name}</h2>
              {treatment && <Chip status={treatment.status}>Consent: {treatment.status === 'granted' ? 'active' : 'revoked'}</Chip>}
            </div>
            <div className="flex flex-wrap gap-4">
              <KV k="MRN" v={p.mrn} />
              <KV k="Date of birth" v={date(p.dateOfBirth)} />
              <KV k="Phone" v={p.phone ?? '—'} />
              <KV k="Doctor" v={p.primaryDoctor ?? '—'} />
            </div>
          </>
        )}
      </QueryState>

      {consents.data && (
        <div className="flex flex-col gap-2 border-t border-gray-200 pt-3">
          <h3 className="text-sm font-semibold">Consent</h3>
          <ul className="flex flex-col gap-1.5">
            {consents.data.data.map((c) => (
              <li key={c.scope} className="flex items-center justify-between gap-3 text-sm">
                <span>{label(c.scope)}</span>
                <span className="flex items-center gap-2">
                  <Chip status={c.status} />
                  {mayChangeConsent && (
                    <button type="button" className="text-xs font-medium text-teal-700 hover:underline" disabled={setConsent.isPending}
                      onClick={() => setConsent.mutate({ scope: c.scope, status: c.status === 'granted' ? 'revoked' : 'granted' })}>
                      {c.status === 'granted' ? 'Revoke' : 'Grant'}
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <ErrorAlert error={setConsent.error} />
        </div>
      )}

      {clinical && (
        <div className="flex flex-col gap-3 border-t border-gray-200 pt-3">
          {record.isPending ? null : record.error ? <ErrorAlert error={record.error} /> : record.data && (
            <>
              <h3 className="text-sm font-semibold">Recent encounters</h3>
              {record.data.data.encounters.length === 0 ? <Empty>No visits yet.</Empty> : (
                <Table head={['Date', 'Reason', 'Status']} widths={[30, 40, 30]}>
                  {record.data.data.encounters.slice(0, 4).map((e) => (
                    <tr key={e.id}>
                      <td>{role === 'doctor' || role === 'nurse' ? <a href={`/encounters/${e.id}`}>{date(e.createdAt)}</a> : date(e.createdAt)}</td>
                      <td>{e.reason ?? '—'}</td>
                      <td><Chip status={e.status} /></td>
                    </tr>
                  ))}
                </Table>
              )}
              {record.data.data.diagnoses.length > 0 && (
                <p className="text-sm text-gray-700">Diagnoses: {record.data.data.diagnoses.map((d) => `${d.code} ${d.description}`).join('; ')}</p>
              )}
              <h3 className="text-sm font-semibold">Lab results</h3>
              {record.data.data.labs.length === 0 ? <Empty>No lab orders.</Empty> : (
                <Table head={['Test', 'Result', 'Flag']} widths={[40, 35, 25]}>
                  {record.data.data.labs.map((l) => (
                    <tr key={l.id}>
                      <td>{l.testCode}</td>
                      <td>{l.value ? `${Number(l.value)} ${l.unit}` : label(l.status)}</td>
                      <td>{l.flag ? <Chip status={l.flag} /> : '—'}</td>
                    </tr>
                  ))}
                </Table>
              )}
            </>
          )}
        </div>
      )}

      {role === 'doctor' && (
        <div className="flex flex-wrap gap-2.5">
          <Button variant="primary" onClick={() => openEncounter.mutate()} disabled={openEncounter.isPending}>Open encounter</Button>
        </div>
      )}
      <ErrorAlert error={openEncounter.error} />
    </Card>
  );
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex min-w-[120px] flex-1 flex-col gap-0.5">
      <div className="text-xs text-gray-600">{k}</div>
      <div className="text-sm font-medium">{v}</div>
    </div>
  );
}

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Enter the full name'),
  dateOfBirth: z.iso.date('Enter a date').refine((d) => new Date(d) <= new Date(), 'Cannot be in the future'),
  phone: z.string().trim().regex(/^\+?[0-9 -]{7,20}$/, 'Enter a valid phone number').optional().or(z.literal('')),
  sex: z.enum(['male', 'female', 'other', '']),
});

function RegisterForm({ onDone }: { onDone: (id: number) => void }) {
  const qc = useQueryClient();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ data: { id: number; name: string }[] }>('/v1/staff?role=doctor') });
  const create = useMutation({
    mutationFn: (body: unknown) => api<{ data: { id: number } }>('/v1/patients', { method: 'POST', body }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['patients'] }); onDone(r.data.id); },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const parsed = registerSchema.safeParse(f);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
      return;
    }
    setErrors({});
    const { phone, sex, ...rest } = parsed.data;
    create.mutate({
      ...rest, ...(phone ? { phone } : {}), ...(sex ? { sex } : {}),
      ...(f.primaryDoctorId ? { primaryDoctorId: Number(f.primaryDoctorId) } : {}),
      consents: { treatment: f.treatment === 'on', dataSharing: false, aiProcessing: f.ai === 'on' },
    });
  }

  return (
    <Card title="Register patient">
      <form onSubmit={submit} className="flex flex-col gap-3.5" noValidate>
        <div className="flex flex-wrap gap-3">
          <Field label="Full name" id="r-name" error={errors.name}><Input id="r-name" name="name" /></Field>
          <Field label="Date of birth" id="r-dob" error={errors.dateOfBirth}><Input id="r-dob" name="dateOfBirth" type="date" /></Field>
        </div>
        <div className="flex flex-wrap gap-3">
          <Field label="Phone" id="r-phone" error={errors.phone}><Input id="r-phone" name="phone" placeholder="+91 90000 00000" /></Field>
          <Field label="Sex" id="r-sex"><Select id="r-sex" name="sex" defaultValue=""><option value="">Not recorded</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option></Select></Field>
          <Field label="Doctor" id="r-doc">
            <Select id="r-doc" name="primaryDoctorId" defaultValue="">
              <option value="">None</option>
              {doctors.data?.data.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-5 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" name="treatment" defaultChecked /> Consents to treatment records</label>
          <label className="flex items-center gap-2"><input type="checkbox" name="ai" /> Consents to AI processing</label>
        </div>
        <ErrorAlert error={create.error} />
        {create.isSuccess && <Alert kind="success">Patient registered.</Alert>}
        <div><Button type="submit" variant="primary" disabled={create.isPending}>{create.isPending ? 'Saving…' : 'Register'}</Button></div>
      </form>
    </Card>
  );
}
