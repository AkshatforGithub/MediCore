'use client';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { NAV, ROLE_LABEL, setSession, type Role, type Session } from '@/lib/session';
import { ErrorAlert, Loading } from '@/components/ui';

interface LoginUser { id: number; name: string; role: Role; department: string | null }

const initials = (n: string) => n.replace(/^Dr\.\s*/, '').split(' ').map((p) => p[0]).slice(0, 2).join('');

export default function LoginPage() {
  const router = useRouter();
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const users = useQuery({ queryKey: ['login-users'], queryFn: () => api<{ data: LoginUser[] }>('/v1/session/users') });
  const chosen = users.data?.data.find((u) => u.id === picked) ?? users.data?.data[0];

  async function signIn() {
    if (!chosen) return;
    setBusy(true);
    setErr(null);
    try {
      const me = await api<{ data: Session }>('/v1/session/me', { headers: { 'x-user-id': String(chosen.id) } });
      setSession({ id: me.data.id, name: me.data.name, role: me.data.role, patientId: me.data.patientId });
      router.replace(NAV[me.data.role][0].href);
    } catch (e) {
      setErr(e);
      setBusy(false);
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#F3F7F6] bg-[radial-gradient(#C9DDD9_1px,transparent_1px)] [background-size:22px_22px] px-4 py-12 text-gray-900">
      <div aria-hidden className="absolute -left-40 -top-56 h-[560px] w-[560px] rounded-full bg-teal-700 opacity-[0.07]" />
      <div aria-hidden className="absolute -bottom-44 -right-32 h-[420px] w-[420px] rounded-full bg-teal-700 opacity-[0.06]" />
      <div aria-hidden className="absolute right-[18%] top-36 h-36 w-36 rounded-full border-2 border-teal-700 opacity-[0.12]" />

      <div className="relative flex w-full max-w-[460px] flex-col gap-5 rounded-2xl border border-[#E2E8E6] bg-white p-9 shadow-[0_1px_2px_rgba(16,24,40,0.04),0_12px_32px_rgba(16,24,40,0.08)]">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-teal-700">
            <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
          </div>
          <div className="text-[17px] font-bold tracking-wide">MediCore</div>
        </div>
        <div className="flex flex-col gap-1.5">
          <h1 className="text-2xl font-bold">Welcome back</h1>
          <p className="text-sm text-gray-600">Choose an account to sign in. What you can see depends on its role.</p>
        </div>

        {users.isPending && <Loading label="Loading accounts…" />}
        <ErrorAlert error={users.error ?? err} />
        {users.data && (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-[13px] font-semibold text-gray-700">Sign in as</legend>
            {users.data.data.map((u) => {
              const sel = chosen?.id === u.id;
              return (
                <label key={u.id}
                  className={`relative flex min-h-12 cursor-pointer items-center gap-3 rounded-[10px] border px-3 py-2 transition-colors focus-within:ring-2 focus-within:ring-teal-700/30 ${sel ? 'border-teal-700 bg-[#F0FAF8]' : 'border-gray-200 bg-white hover:border-[#99C7BF]'}`}>
                  <input type="radio" name="user" className="sr-only" checked={sel} onChange={() => setPicked(u.id)} />
                  <span aria-hidden className={`flex h-8 w-8 flex-none items-center justify-center rounded-full text-xs font-bold ${sel ? 'bg-teal-700 text-white' : 'bg-[#E6F2F0] text-teal-700'}`}>{initials(u.name)}</span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-semibold">{u.name}</span>
                    <span className="text-xs text-gray-600">{ROLE_LABEL[u.role]}{u.department && u.role !== 'patient' ? ` · ${u.department}` : ''}</span>
                  </span>
                  {sel && <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#0F766E" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L20 7" /></svg>}
                </label>
              );
            })}
          </fieldset>
        )}

        <button type="button" onClick={signIn} disabled={!chosen || busy}
          className="flex h-[46px] items-center justify-center gap-2 rounded-[10px] bg-teal-700 text-[15px] font-semibold text-white hover:bg-teal-800 disabled:opacity-60">
          {busy ? 'Signing in…' : `Continue${chosen ? ` as ${chosen.name}` : ''}`}
          <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
        </button>
        <p className="text-center text-xs text-gray-600">Demo environment · synthetic patient data only</p>
      </div>
    </div>
  );
}
