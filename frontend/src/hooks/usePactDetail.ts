import { useQuery } from '@tanstack/react-query'

import { fetchCommitment } from '@/lib/api'
import { commitmentKeys } from '@/lib/queryKeys'

/**
 * Fetches the authoritative on-chain record for a single pact.
 * Returns loading / error / data following the existing hook conventions.
 */
export function usePactDetail(id: number | null) {
  return useQuery({
    queryKey: commitmentKeys.detail(id ?? 0),
    queryFn: ({ signal }) => fetchCommitment(id!, signal),
    enabled: id !== null && id > 0,
    staleTime: 30_000,
    retry: 2,
  })
}
