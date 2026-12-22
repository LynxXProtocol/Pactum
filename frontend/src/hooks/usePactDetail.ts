import { useQuery } from '@tanstack/react-query'

import { fetchCommitment } from '@/lib/api'
import { commitmentKeys } from '@/lib/queryKeys'

/**
 * Fetches the authoritative on-chain record for a single pact.
 * Returns loading / error / data following the existing hook conventions.
 */
export function usePactDetail(id: string | number | null) {
  return useQuery({
    queryKey: commitmentKeys.detail(id ?? 0),
    queryFn: ({ signal }) => fetchCommitment(id!, signal),
    enabled: id !== null && /^[1-9]\d*$/.test(String(id)),
    staleTime: 30_000,
    retry: 2,
  })
}
