import {useQuery, useMutation, useQueryClient} from '@tanstack/react-query'
import {toast} from 'sonner'
import {api} from '@/lib/api'
import type {SettingsSchema} from '#settings'

// TODO: set actual cache times. We don't expect settings to change until the user updates them.
export function useSettings() {
	return useQuery({
		queryKey: ['config', 'settings'],
		queryFn: () => api<SettingsSchema>('/config/settings'),
		// Tune these to taste
		staleTime: 30_000,
		refetchInterval: 30_000,
	})
}

type ConfigUpdate = {settings?: Partial<SettingsSchema>; customOptions?: string}
export type SavedConfig = {settings?: SettingsSchema; customOptions?: string}

// Saves the changed settings and/or the changed custom bitcoin.conf overrides in a single request, so that Bitcoin Core
// only restarts once. Whatever is left out is left unchanged, and the response has what was saved for each part given.
export function useSaveConfig() {
	const qc = useQueryClient()

	return useMutation({
		mutationFn: (update: ConfigUpdate) => api<SavedConfig>('/config', {method: 'PATCH', body: update}),

		// Update/invalidate the cache so all components see the new values
		onSuccess: (saved: SavedConfig) => {
			if (saved.settings) qc.setQueryData(['config', 'settings'], saved.settings)
			if (saved.customOptions !== undefined) {
				qc.setQueryData(['config', 'custom-options'], {lines: saved.customOptions})
			}

			// clear crash UI
			qc.setQueryData(['bitcoind', 'exit'], null)

			// clear bitcoin crash toast if it is still showing
			toast.dismiss('bitcoind-exit')

			// Purge and kickoff background refetches for rpc data
			qc.removeQueries({queryKey: ['rpc']})
			qc.invalidateQueries({queryKey: ['rpc']})

			// Invalidate version cache so header updates
			qc.invalidateQueries({queryKey: ['bitcoind', 'version']})
		},

		// We can't always tell how far a failed save got (e.g., the connection dropped while Bitcoin Core was restarting),
		// so re-fetch what is actually saved. Unsaved edits are kept if nothing changed on the server.
		onError: () => {
			// Not returned, so that the error is reported right away instead of after the re-fetch
			qc.invalidateQueries({queryKey: ['config']})
		},
	})
}

export function useRestoreDefaults() {
	const qc = useQueryClient()

	return useMutation({
		// No payload – just POST with empty body
		mutationFn: () => api<SettingsSchema>('/config/restore-defaults', {method: 'POST', body: {}}),

		onSuccess: (fresh: SettingsSchema) => {
			qc.setQueryData(['config', 'settings'], fresh)

			// clear crash UI
			qc.setQueryData(['bitcoind', 'exit'], null)

			// clear bitcoin crash toast if it is still showing
			toast.dismiss('bitcoind-exit')

			// Purge and kickoff background refetches for rpc data
			qc.removeQueries({queryKey: ['rpc']})
			qc.invalidateQueries({queryKey: ['rpc']})

			// Invalidate version cache so header updates
			qc.invalidateQueries({queryKey: ['bitcoind', 'version']})
		},
	})
}
