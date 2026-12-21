import { useQuery } from '@tanstack/react-query'

import { fetchPactEvents } from '@/lib/api'
import { commitmentKeys } from '@/lib/queryKeys'

/**
 * Fetches the ordered event timeline for a single pact.
 * Events are returned newest-first from the API; this hook passes them through as-is.
 */
export function usePactEvents(pactId: string | number | null) {
  return useQuery({
    queryKey: commitmentKeys.events(pactId ?? 0),
    queryFn: ({ signal }) => fetchPactEvents(pactId!, signal),
    enabled: pactId !== null && /^[1-9]\d*$/.test(String(pactId)),
    staleTime: 30_000,
    retry: 2,
  })
}
