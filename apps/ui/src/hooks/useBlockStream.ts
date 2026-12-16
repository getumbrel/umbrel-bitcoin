import {useEffect, useRef} from 'react'
import {useQueryClient} from '@tanstack/react-query'

import {subscribeWebSocket} from '../lib/websocket.js'
import {useSyncStatus} from './useSyncStatus'
import {syncStage} from '@/lib/sync-progress'

import {blockPagesKey, blockStreamHandlers} from '../lib/block-stream.js'

// Single global WebSocket for real-time block updates.
// Call once in the app shell (Layout). On new block, updates every
// ['rpc', 'blocks', *] query cache so all consumers (home page cubes,
// insights charts) stay in sync without their own WebSocket connections.

export function useBlockStream() {
	const qc = useQueryClient()
	const {data: syncStatus, isError} = useSyncStatus()
	const stage = syncStage(syncStatus)

	// The polled height going DOWN (invalidateblock, reindex) means cached
	// blocks and history pages may hold blocks that left the chain. Core doesn't
	// announce blocks being disconnected without a new tip, so the backend can't
	// send a reorg message for this case. Reorgs to a new tip arrive over the
	// WebSocket instead (see lib/block-stream.ts).
	const prevHeightRef = useRef(0)
	useEffect(() => {
		const height = syncStatus?.blockHeight ?? 0
		const prev = prevHeightRef.current
		prevHeightRef.current = height
		if (height > 0 && height < prev) {
			void qc.invalidateQueries({queryKey: ['rpc', 'blocks']})
			void qc.invalidateQueries({queryKey: blockPagesKey})
		}
	}, [syncStatus?.blockHeight, qc])

	useEffect(() => {
		// A restarted backend can accept sockets before Core's RPC is ready.
		// Reconnect and catch up when the polled RPC query recovers.
		if (stage !== 'synced' || isError) return

		return subscribeWebSocket('blocks', blockStreamHandlers(qc))
	}, [stage, isError, qc])
}
