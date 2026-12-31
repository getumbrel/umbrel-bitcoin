import type {QueryClient, QueryFilters} from '@tanstack/react-query'
import type {Block, BlockReorgMessage} from '#types'

// History block pages: the query-key contract shared by useBlockWindow
// (fetching) and the handlers below (invalidation on new blocks).
//
// Heights are grouped into fixed pages of BLOCK_PAGE_SIZE blocks, aligned to
// multiples of BLOCK_PAGE_SIZE, so scroll positions map to stable query keys.
//
// The key namespace deliberately does NOT extend ['rpc', 'blocks']: the
// handlers below mass-update every query under that prefix with each
// WebSocket block, which would corrupt cached pages. It still lives under
// ['rpc'] so the settings mutations' removeQueries(['rpc']) wipes pages on a
// network switch like everything else.
export const BLOCK_PAGE_SIZE = 25

export const blockPagesKey = ['rpc', 'blocks-page'] as const

export const blockPageKey = (pageStart: number) => [...blockPagesKey, pageStart]

// The aligned start of the page containing `height`
export const blockPageStart = (height: number) => Math.floor(height / BLOCK_PAGE_SIZE) * BLOCK_PAGE_SIZE

// Whether a cached page holds every block it can: up to its last height, or
// up to the tip for the partial page at the top of the chain
export function blockPageIsComplete(data: Block[] | undefined, pageStart: number, tipHeight: number) {
	const maxCovered = data && data.length > 0 ? data[data.length - 1].height : pageStart - 1
	return maxCovered >= Math.min(pageStart + BLOCK_PAGE_SIZE - 1, tipHeight)
}

// Marks stale every given page that is missing blocks below the tip, so the
// ones on screen refetch. Needed while Core is out of IBD but still catching
// up to its headers: the polled height advances, but the backend sends no
// block announcements until the node reaches the tip, so nothing else
// refreshes the page. Pages already being refreshed are left alone.
// Returns whether any page was marked.
export function refreshIncompleteBlockPages(qc: QueryClient, pageStarts: number[], tipHeight: number) {
	let refreshed = false
	for (const pageStart of pageStarts) {
		const state = qc.getQueryState<Block[]>(blockPageKey(pageStart))
		// Never fetched, or its first fetch is still running
		if (!state || state.data === undefined) continue
		if (state.isInvalidated || state.fetchStatus === 'fetching') continue
		if (blockPageIsComplete(state.data, pageStart, tipHeight)) continue
		void qc.invalidateQueries({queryKey: blockPageKey(pageStart)})
		refreshed = true
	}
	return refreshed
}

export function blockStreamHandlers(qc: QueryClient) {
	return {
		onOpen: () => {
			// Catch up any blocks missed while disconnected (including a backend restart).
			void qc.invalidateQueries({queryKey: ['rpc', 'blocks']})
			// History pages are cached as immutable, so a page on screen that was
			// the partial tip page when the socket dropped would otherwise keep
			// showing placeholders for every block mined while disconnected.
			// Only mounted pages are touched; the rest re-check coverage on mount.
			void qc.invalidateQueries({queryKey: blockPagesKey, type: 'active'})
		},
		onMessage: (ev: MessageEvent) => {
			try {
				const message = JSON.parse(ev.data) as Block | BlockReorgMessage

				// Core switched branches: every block from forkHeight up may have been
				// replaced. The backend has already dropped them from its caches, so
				// refetch the tip lists and every history page that reaches the fork
				// (pages off screen refetch when they next mount).
				if ('type' in message) {
					if (message.type !== 'reorg' || !Number.isInteger(message.forkHeight)) return
					const {forkHeight} = message
					// Invalidation alone reuses an in-flight initial request. Its
					// response could cache the old branch as fresh indefinitely.
					const refresh = (filters: QueryFilters) => {
						void qc.cancelQueries(filters)
						void qc.invalidateQueries(filters)
					}
					refresh({queryKey: ['rpc', 'blocks']})
					refresh({
						queryKey: blockPagesKey,
						predicate: (query) => Number(query.queryKey[2]) + BLOCK_PAGE_SIZE > forkHeight,
					})
					return
				}

				const block = message
				// Cancel a catch-up response that could overwrite this event with an older tip.
				const catchUp = qc.isFetching({queryKey: ['rpc', 'blocks']})
					? qc.cancelQueries({queryKey: ['rpc', 'blocks']})
					: undefined

				// Update every ['rpc', 'blocks', *] cache (limit=5, limit=200, etc.)
				qc.setQueriesData<Block[]>({queryKey: ['rpc', 'blocks']}, (old) => {
					if (!old) return old
					if (old.some((b) => b.hash === block.hash)) return old
					// Maintain oldest-first order (matching REST response)
					return [...old, block].sort((a, b) => a.height - b.height).slice(-old.length)
				})
				if (catchUp) void catchUp.then(() => qc.invalidateQueries({queryKey: ['rpc', 'blocks']}))

				// The history page containing this block is cached as immutable
				// (staleTime Infinity) — mark it stale so its coverage catches up
				void qc.invalidateQueries({queryKey: blockPageKey(blockPageStart(block.height))})
			} catch {
				/* ignore bad JSON */
			}
		},
	}
}
