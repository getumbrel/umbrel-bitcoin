import {useRef, useEffect} from 'react'

import {syncStage} from '@/lib/sync-progress'

import type {SyncStatus} from '#types'

// Measures the real sync rate (blocks/sec) from consecutive sync polls and
// smooths it with an EMA. During the headers stages, progress shows up in
// validatedHeaderHeight instead of blockHeight, so we measure that.
//
// Returned as a ref: Chain reads it inside useFrame to drive the train speed.
export function useSyncRate(syncStatus?: SyncStatus) {
	const rateRef = useRef(0)
	const sampleRef = useRef<{kind: 'headers' | 'blocks'; height: number; t: number} | null>(null)

	useEffect(() => {
		if (!syncStatus) return

		const stage = syncStage(syncStatus)
		const kind = stage === 'headers' || stage === 'pre-headers' ? 'headers' : 'blocks'
		const height = kind === 'headers' ? syncStatus.validatedHeaderHeight : syncStatus.blockHeight
		const now = performance.now() / 1000
		const prev = sampleRef.current

		// Start over when the measured metric switched (headers -> blocks) or
		// the height went backwards (reorg, reindex, network switch): the old
		// EMA is meaningless for the new sequence
		if (!prev || prev.kind !== kind || height < prev.height) {
			rateRef.current = 0
			sampleRef.current = {kind, height, t: now}
			return
		}

		if (now - prev.t > 0.5) {
			const instantRate = (height - prev.height) / (now - prev.t)
			rateRef.current = rateRef.current * 0.7 + instantRate * 0.3
			sampleRef.current = {kind, height, t: now}
		}
	}, [syncStatus])

	return rateRef
}
