import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { AccountQueries, sessionClient } from '../account-query-ownership';

describe('private account query ownership', () => {
  it('carries only public results into the new in-memory client', () => {
    const alice = sessionClient();
    for (const root of ['notifications', 'subscription', 'subscription-poll', 'unknown']) {
      alice.setQueryData([root, 30], 'private');
    }
    alice.setQueryData(['jobs', 'search'], ['public job'], { updatedAt: 123 });
    const bob = sessionClient(alice);
    expect(bob.getQueriesData({})).toEqual([[['jobs', 'search'], ['public job']]]);
    expect(bob.getQueryState(['jobs', 'search'])?.dataUpdatedAt).toBe(123);
    alice.clear();
    bob.clear();
  });

  it('never restores a late response to the next session', async () => {
    const alice = sessionClient();
    let finish!: (value: string) => void;
    const pending = alice.fetchQuery({
      queryKey: ['notifications'],
      queryFn: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    });
    const bob = sessionClient(alice);
    bob.setQueryData(['notifications'], 'bob');
    finish('alice');
    await pending;
    expect(bob.getQueryData(['notifications'])).toBe('bob');
    alice.clear();
    bob.clear();
  });

  it('replaces observers before rendering the next subject and clears the old client', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const seen: unknown[] = [];
    let current!: QueryClient;
    function Screen({ subject }: { subject: string | null }) {
      current = useQueryClient();
      const query = useQuery({
        queryKey: ['notifications', 30],
        enabled: false,
        queryFn: async () => subject,
        initialData: subject === 'alice' ? 'private' : undefined,
      });
      seen.push([subject, query.data]);
      return null;
    }
    const screen = (subject: string | null) =>
      createElement(AccountQueries, { subject }, createElement(Screen, { subject }));
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(screen('alice'));
    });
    const first = current;
    expect(seen.at(-1)).toEqual(['alice', 'private']);
    await act(async () => renderer.update(screen('bob')));
    expect(seen.at(-1)).toEqual(['bob', undefined]);
    expect(seen).not.toContainEqual(['bob', 'private']);
    expect(first.getQueryCache().getAll()).toHaveLength(0);
    const second = current;
    second.setQueryData(['subscription'], 'private');
    await act(async () => renderer.update(screen(null)));
    expect(second.getQueryCache().getAll()).toHaveLength(0);
    expect(current.getQueryData(['subscription'])).toBeUndefined();
    await act(async () => renderer.unmount());
  });
});
