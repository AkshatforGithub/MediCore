'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Shell } from '@/components/Shell';
import { Alert, Button, Card, Chip, Empty, ErrorAlert, Field, Input, PageTitle, QueryState, Select, Table } from '@/components/ui';
import { api, ApiError, newKey } from '@/lib/api';
import { date, time, today } from '@/lib/format';
import { useSession } from '@/lib/session';

interface Appt { id: number; patientId: number; patient: string; doctorId: number; doctor: string; startsAt: string; endsAt: string; status: string; reason: string | null }
interface Slot { startsAt: string; endsAt: string }

const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

export default function AppointmentsPage() {
  const { session } = useSession();
  const qc = useQueryClient();
  const role = session?.role;
  const isPatient = role === 'patient';
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: () => api<{ data: { id: number; name: string; department: string }[] }>('/v1/staff?role=doctor'), enabled: !!session });
  const patients = useQuery({ queryKey: ['patients', ''], queryFn: () => api<{ data: { id: number; name: string; mrn: string }[] }>('/v1/patients?pageSize=100'), enabled: !!session && !isPatient });

  const [doctorId, setDoctorId] = useState<number | null>(null);
  const [day, setDay] = useState(tomorrow());
  const doctor = doctorId ?? (role === 'doctor' ? session!.id : doctors.data?.data[0]?.id ?? null);

  const schedule = useQuery({
    queryKey: ['appointments', isPatient ? 'mine' : doctor, isPatient ? '' : day],
    queryFn: () => api<{ data: Appt[] }>(isPatient ? '/v1/appointments' : `/v1/appointments?doctorId=${doctor}&date=${day}`),
    enabled: !!session && (isPatient || !!doctor),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['appointments'] }).then(() => qc.invalidateQueries({ queryKey: ['slots'] })).then(() => qc.invalidateQueries({ queryKey: ['waitlist'] }));

  const cancel = useMutation({ mutationFn: (id: number) => api<{ data: { promoted: Appt | null } }>(`/v1/appointments/${id}/cancel`, { method: 'POST' }), onSuccess: refresh });
  const checkIn = useMutation({ mutationFn: (id: number) => api(`/v1/appointments/${id}/check-in`, { method: 'POST' }), onSuccess: refresh });

  return (
    <Shell>
      <PageTitle title="Appointments" sub={isPatient ? 'Book and manage your visits.' : 'Book, cancel and manage the waitlist. Times are in UTC.'} />
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[1_1_400px] flex-col gap-6">
          <BookForm doctors={doctors.data?.data ?? []} patients={isPatient ? [{ id: session!.patientId!, name: session!.name, mrn: '' }] : patients.data?.data ?? []}
            doctor={doctor} setDoctor={setDoctorId} day={day} setDay={setDay} onBooked={refresh} canWaitlist={role === 'receptionist' || role === 'admin'} />
        </div>
        <div className="flex min-w-0 flex-[1_1_520px] flex-col gap-6">
          <Card title={isPatient ? 'Your appointments' : `${date(day)} — ${doctors.data?.data.find((d) => d.id === doctor)?.name ?? ''}`}>
            {cancel.data?.data.promoted && <Alert kind="success">Cancelled. The freed slot was booked for the next patient on the waitlist.</Alert>}
            <ErrorAlert error={cancel.error ?? checkIn.error} />
            <QueryState q={schedule} empty={(d) => d.data.length === 0}>
              {(d) => (
                <Table head={isPatient ? ['Date', 'Time', 'Doctor', 'Status', ''] : ['Time', 'Patient', 'Reason', 'Status', '']} widths={[18, 26, 24, 16, 16]}>
                  {d.data.map((a) => {
                    const active = a.status === 'booked' || a.status === 'checked_in';
                    const isToday = a.startsAt.slice(0, 10) === today();
                    return (
                      <tr key={a.id}>
                        {isPatient ? <><td>{date(a.startsAt)}</td><td>{time(a.startsAt)}</td><td>{a.doctor}</td></>
                          : <><td>{time(a.startsAt)}</td><td>{a.patient}</td><td>{a.reason ?? '—'}</td></>}
                        <td><Chip status={a.status} /></td>
                        <td className="whitespace-nowrap">
                          {active && new Date(a.startsAt) > new Date() && <Button className="h-9 px-3 text-[13px]" onClick={() => cancel.mutate(a.id)} disabled={cancel.isPending}>Cancel</Button>}
                          {a.status === 'booked' && isToday && (role === 'receptionist' || role === 'nurse' || role === 'admin') &&
                            <Button className="ml-2 h-9 px-3 text-[13px]" onClick={() => checkIn.mutate(a.id)}>Check in</Button>}
                        </td>
                      </tr>
                    );
                  })}
                </Table>
              )}
            </QueryState>
          </Card>
          {!isPatient && role !== 'nurse' && <Waitlist doctor={doctor} />}
        </div>
      </div>
    </Shell>
  );
}

function BookForm({ doctors, patients, doctor, setDoctor, day, setDay, onBooked, canWaitlist }: {
  doctors: { id: number; name: string; department: string }[]; patients: { id: number; name: string; mrn: string }[];
  doctor: number | null; setDoctor: (id: number) => void; day: string; setDay: (d: string) => void; onBooked: () => void; canWaitlist: boolean;
}) {
  const qc = useQueryClient();
  const [patientId, setPatientId] = useState<number | null>(null);
  const [slot, setSlot] = useState('');
  const [reason, setReason] = useState('Follow-up');
  const patient = patientId ?? patients[0]?.id ?? null;
  // One key per intended booking, so a double click or a retry never books twice.
  const key = useMemo(() => newKey(), [patient, doctor, slot]); // eslint-disable-line react-hooks/exhaustive-deps

  const slots = useQuery({
    queryKey: ['slots', doctor, day],
    queryFn: () => api<{ data: Slot[] }>(`/v1/doctors/${doctor}/slots?date=${day}`),
    enabled: !!doctor && !!day,
  });
  const chosen = slots.data?.data.find((s) => s.startsAt === slot) ?? slots.data?.data[0];

  const book = useMutation({
    mutationFn: () => api<{ data: Appt }>('/v1/appointments', {
      method: 'POST', headers: { 'idempotency-key': key },
      body: { patientId: patient, doctorId: doctor, startsAt: chosen!.startsAt, endsAt: chosen!.endsAt, reason },
    }),
    onSuccess: () => { setSlot(''); onBooked(); },
    onError: () => qc.invalidateQueries({ queryKey: ['slots'] }),
  });
  const waitlist = useMutation({
    mutationFn: () => api('/v1/waitlist', { method: 'POST', body: { patientId: patient, doctorId: doctor, preferredDate: day } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['waitlist'] }),
  });
  const taken = book.error instanceof ApiError && book.error.code === 'SLOT_TAKEN';

  return (
    <Card title="Book appointment">
      <div className="flex flex-wrap gap-3">
        <Field label="Patient" id="b-patient">
          <Select id="b-patient" value={patient ?? ''} onChange={(e) => setPatientId(Number(e.target.value))} disabled={patients.length <= 1}>
            {patients.map((p) => <option key={p.id} value={p.id}>{p.name}{p.mrn ? ` (${p.mrn})` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Doctor" id="b-doctor">
          <Select id="b-doctor" value={doctor ?? ''} onChange={(e) => { setDoctor(Number(e.target.value)); setSlot(''); }}>
            {doctors.map((d) => <option key={d.id} value={d.id}>{d.name} — {d.department}</option>)}
          </Select>
        </Field>
      </div>
      <div className="flex flex-wrap gap-3">
        <Field label="Date" id="b-date"><Input id="b-date" type="date" value={day} min={today()} onChange={(e) => { setDay(e.target.value); setSlot(''); }} /></Field>
        <Field label="Time (UTC)" id="b-time">
          <Select id="b-time" value={chosen?.startsAt ?? ''} onChange={(e) => setSlot(e.target.value)} disabled={!slots.data?.data.length}>
            {slots.isPending ? <option>Loading…</option> : slots.data?.data.length ? slots.data.data.map((s) => <option key={s.startsAt} value={s.startsAt}>{time(s.startsAt)} – {time(s.endsAt)}</option>) : <option>No free slots</option>}
          </Select>
        </Field>
      </div>
      <Field label="Reason" id="b-reason"><Input id="b-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
      {slots.data && slots.data.data.length === 0 && <Alert kind="info">No free slots that day.{canWaitlist ? ' You can add the patient to the waitlist.' : ''}</Alert>}
      <ErrorAlert error={book.error} />
      {taken && canWaitlist && <Alert kind="info">Pick another slot or add the patient to the waitlist.</Alert>}
      {book.isSuccess && <Alert kind="success">Booked for {date(book.data.data.startsAt)} at {time(book.data.data.startsAt)} UTC.</Alert>}
      <ErrorAlert error={waitlist.error} />
      {waitlist.isSuccess && <Alert kind="success">Added to the waitlist.</Alert>}
      <div className="flex flex-wrap gap-2.5">
        <Button variant="primary" onClick={() => book.mutate()} disabled={!chosen || !patient || book.isPending}>{book.isPending ? 'Booking…' : 'Book'}</Button>
        {canWaitlist && <Button onClick={() => waitlist.mutate()} disabled={!patient || !doctor || waitlist.isPending}>Add to waitlist</Button>}
      </div>
    </Card>
  );
}

function Waitlist({ doctor }: { doctor: number | null }) {
  const q = useQuery({
    queryKey: ['waitlist', doctor],
    queryFn: () => api<{ data: { id: number; patient: string; preferredDate: string }[] }>(`/v1/waitlist?doctorId=${doctor}`),
    enabled: !!doctor,
  });
  return (
    <Card title="Waitlist">
      <QueryState q={q}>
        {(d) => d.data.length === 0 ? <Empty>No one is waiting.</Empty> : (
          <Table head={['#', 'Patient', 'Wanted']} widths={[10, 50, 40]}>
            {d.data.map((w, i) => <tr key={w.id}><td>{i + 1}</td><td>{w.patient}</td><td>{date(w.preferredDate)}</td></tr>)}
          </Table>
        )}
      </QueryState>
    </Card>
  );
}
