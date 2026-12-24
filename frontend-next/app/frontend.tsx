'use client';

import dynamic from 'next/dynamic';

const Pactum = dynamic(() => import('./pactum'), {
  ssr: false,
  loading: () => <main>Loading Pactum…</main>,
});

export default function Frontend() {
  return <Pactum />;
}
