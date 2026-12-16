import {useEffect, useMemo, useRef} from 'react'
import {useQueries, useQueryClient} from '@tanstack/react-query'

import {api} from '@/lib/api'
import {
	BLOCK_PAGE_SIZE,
	blockPageIsComplete,
	blockPageKey,
	blockPageStart,
	refreshIncompleteBlockPages,
} from '@/lib/block-stream'

import type {Block} from '#types'

const PAGE = BLOCK_PAGE_SIZE

// While the node catches up, each refresh makes it read the newest few blocks
// again (the backend doesn't keep blocks this close to the tip), so space
// refreshes out instead of sending one with every sync poll
const CATCH_UP_REFRESH_MS = 5000

// History block data for the scrollable chain.
//
// Heights are grouped into fixed pages of PAGE blocks (aligned to multiples of
// PAGE) so that scroll positions map to stable query keys. Pages of fully
// buried blocks are immutable, so they cache forever. The partial page at the
// tip is kept fresh by the block stream handlers (lib/block-stream.ts): they
// invalidate it whenever a new block arrives over the WebSocket, and invalidate
// all pages when the socket (re)connects, so pages on screen catch up on blocks
// mined while it was down. refetchOnMount re-checks coverage for pages that
// were off screen at the time. While the node is catching up to its headers
// no blocks arrive over the WebSocket, so pages on screen are also re-checked
// against the polled tip height.
//
// The backend rejects a page when any height in it fails to fetch, so a
// successful response always covers its full clamped range — there are no
// silent interior holes to detect here.
//
// Returns a Map<height, Block> covering the requested window (plus one page of
// older blocks as prefetch, since users scroll back through history).
export function useBlockWindow({
	start,
	end,
	minHeight,
	tipHeight,
	enabled,
}: {
	start: number
	end: number
	minHeight: number
	tipHeight: number
	enabled: boolean
}) {
	const pages = useMemo(() => {
		if (!enabled || end < start) return []
		const lo = Math.max(minHeight, start - PAGE) // prefetch one page in the scroll-back direction
		const first = blockPageStart(lo)
		const last = blockPageStart(Math.max(end, lo))
		const out: number[] = []
		for (let p = first; p <= last; p += PAGE) out.push(p)
		return out
	}, [start, end, minHeight, enabled])

	const blocks = useQueries({
		queries: pages.map((p) => ({
			queryKey: blockPageKey(p),
			queryFn: () => api<Block[]>(`/rpc/blocks?limit=${PAGE}&beforeHeight=${p + PAGE}`),
			// Blocks are immutable; a fully-covered page never changes.
			staleTime: Infinity,
			gcTime: 10 * 60 * 1000,
			// Refetch a page when it was invalidated (a reorg replaced some of its
			// blocks, or it was the tip page when a block arrived), or when it was
			// cached as the partial tip page and is missing blocks mined since.
			refetchOnMount: (query: {state: {data?: Block[]; isInvalidated: boolean}}) => {
				if (query.state.isInvalidated) return 'always' as const
				const data = query.state.data
				if (!data || data.length === 0) return true
				return blockPageIsComplete(data, p, tipHeight) ? false : ('always' as const)
			},
		})),
		// Combine to a flat array (not a Map): arrays of cached Block references
		// are structurally shared by React Query, so the reference stays stable
		// across renders unless the data actually changed.
		combine: (results) => results.flatMap((result) => result.data ?? []),
	})

	// Pages on screen that fall behind the polled height (see
	// refreshIncompleteBlockPages). The timer covers a height that stops
	// advancing before the next refresh is due, and `blocks` a height that
	// advanced while a page was still loading.
	const qc = useQueryClient()
	const lastRefreshRef = useRef(0)
	useEffect(() => {
		if (pages.length === 0) return
		const refresh = () => {
			if (refreshIncompleteBlockPages(qc, pages, tipHeight)) lastRefreshRef.current = Date.now()
		}
		const wait = lastRefreshRef.current + CATCH_UP_REFRESH_MS - Date.now()
		if (wait <= 0) return refresh()
		const timer = setTimeout(refresh, wait)
		return () => clearTimeout(timer)
	}, [qc, pages, tipHeight, blocks])

	return useMemo(() => {
		const map = new Map<number, Block>()
		for (const block of blocks) map.set(block.height, block)
		return map
	}, [blocks])
}
