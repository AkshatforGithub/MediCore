'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { NAV, useSession } from '@/lib/session';

export default function Home() {
  const { session, ready } = useSession();
  const router = useRouter();
  useEffect(() => {
    if (!ready) return;
    router.replace(session ? NAV[session.role][0].href : '/login');
  }, [ready, session, router]);
  return null;
}
