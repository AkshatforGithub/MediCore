'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Shell } from '@/components/Shell';
import { Chip, PageTitle, QueryState, Table } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSession } from '@/lib/session';

export default function EncountersPage() {
  const { session } = useSession();
  const q = useQuery({
    queryKey: ['encounters'],
    queryFn: () => api<{ data: { id: number; patient: string; status: string; reason: string | null; createdAt: string }[] }>('/v1/encounters'),
    enabled: !!session,
  });
  return (
    <Shell roles={['doctor', 'nurse', 'admin']}>
      <PageTitle title="Encounters" sub="Visits that are open or recently finished. Start a new one from a patient's page." />
      <QueryState q={q} empty={(d) => d.data.length === 0}>
        {(d) => (
          <Table head={['Patient', 'Reason', 'Opened', 'Status']} widths={[28, 32, 24, 16]}>
            {d.data.map((e) => (
              <tr key={e.id}>
                <td><Link href={`/encounters/${e.id}`} className="font-medium">{e.patient}</Link></td>
                <td>{e.reason ?? '—'}</td>
                <td>{dateTime(e.createdAt)}</td>
                <td><Chip status={e.status} /></td>
              </tr>
            ))}
          </Table>
        )}
      </QueryState>
    </Shell>
  );
}
