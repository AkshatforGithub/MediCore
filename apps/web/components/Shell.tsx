'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { NAV, ROLE_LABEL, setSession, useSession, type Role } from '@/lib/session';
import { Loading } from './ui';

/** Page frame for signed-in screens. Sends signed-out visitors to the login page. */
export function Shell({ children, roles }: { children: ReactNode; roles?: Role[] }) {
  const { session, ready } = useSession();
  const router = useRouter();
  const path = usePathname();
  const qc = useQueryClient();

  useEffect(() => {
    if (ready && !session) router.replace('/login');
  }, [ready, session, router]);

  if (!ready || !session) return <div className="min-h-screen bg-gray-50"><Loading /></div>;

  const allowed = !roles || roles.includes(session.role);
  const logout = () => { setSession(null); qc.clear(); router.replace('/login'); };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="flex flex-wrap items-center gap-x-8 gap-y-3 border-b border-gray-200 bg-white px-8 py-3">
        <Link href="/" className="text-base font-bold tracking-wide text-teal-700 no-underline">MEDICORE</Link>
        <nav className="flex flex-1 flex-wrap gap-5" aria-label="Main">
          {NAV[session.role].map((n) => {
            const active = path.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} aria-current={active ? 'page' : undefined}
                className={`border-b-2 px-0.5 py-1.5 text-sm no-underline ${active ? 'border-teal-700 font-semibold text-teal-700' : 'border-transparent font-medium text-gray-700 hover:text-gray-900'}`}>
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="flex items-center gap-3.5 text-sm">
          <span className="text-gray-700">{session.name} · {ROLE_LABEL[session.role]}</span>
          <button type="button" onClick={logout} className="font-medium text-teal-700 hover:text-teal-800">Log out</button>
        </div>
      </header>
      <main className="mx-auto flex max-w-[1200px] flex-col gap-6 px-8 py-7">
        {allowed ? children : <p className="text-sm text-gray-700">This page is not available for your role.</p>}
      </main>
    </div>
  );
}
