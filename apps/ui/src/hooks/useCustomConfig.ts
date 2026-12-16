import {useQuery} from '@tanstack/react-query'
import {api} from '@/lib/api'

type CustomConfigResponse = {lines: string}

// Returns `{ lines }` where `lines` is the text after the banner in bitcoin.conf.
export function useCustomConfig() {
	return useQuery({
		queryKey: ['config', 'custom-options'],
		queryFn: () => api<CustomConfigResponse>('/config/custom-options'),
		staleTime: 30_000,
	})
}
