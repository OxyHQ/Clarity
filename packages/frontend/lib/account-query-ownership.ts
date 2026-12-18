import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, useEffect, useState, type PropsWithChildren } from 'react';

// Oxy owns its Bloom data store. Clarity's remaining TanStack reads live
// only in memory. Carry completed public results across a session change,
// never observers, promises, mutations or private query keys.
const publicRoots = new Set(['jobs', 'products', 'news', 'market']);

export function sessionClient(previous?: QueryClient): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { networkMode: 'offlineFirst' },
      mutations: { networkMode: 'offlineFirst', retry: false },
    },
  });
  for (const query of previous?.getQueryCache().getAll() ?? []) {
    const [root] = query.queryKey;
    if (typeof root === 'string' && publicRoots.has(root) && query.state.status === 'success') {
      client.setQueryData(query.queryKey, query.state.data, {
        updatedAt: query.state.dataUpdatedAt,
      });
    }
  }
  return client;
}

export function AccountQueries({
  subject,
  children,
}: PropsWithChildren<{ subject: string | null }>) {
  const [owner, setOwner] = useState(() => ({ subject, client: sessionClient(), generation: 0 }));
  useEffect(() => () => owner.client.clear(), [owner.client]);
  if (owner.subject !== subject) {
    setOwner({ subject, client: sessionClient(owner.client), generation: owner.generation + 1 });
    return null;
  }
  // An existing observer can keep its old client. Remount it before it
  // renders the next subject, including on logout.
  return createElement(
    QueryClientProvider,
    { key: owner.generation, client: owner.client },
    children,
  );
}
