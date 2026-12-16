// Reorg detection for the height-keyed block caches.
//
// Bitcoin Core's ZMQ hashblock only announces the new chain tip. When Core
// switches to a competing branch, the blocks it switched to below the new tip
// are never announced, so a cache keyed by height would keep serving the
// orphaned blocks. Each new tip is therefore checked against what is cached
// below it before it is cached itself.
//
// Kept free of runtime imports so it can be tested without Core or ZMQ.

import type {Block} from '#types'

type Tip = {height: number; hash: string; previousblockhash?: string}

// Removes every cached block that is no longer on the active chain ending at
// `tip`. Returns the lowest height removed (everything from there up may have
// changed), or undefined when the caches already agree with the chain.
//
// The normal case — the tip builds on the block cached one height below —
// costs no RPC calls. Each block replaced by a reorg costs one getblockhash.
// The walk stops at the first height with nothing cached: there is nothing to
// fix there, and finding the expected hash further down would cost RPCs.
export async function dropReorgedBlocks(
	caches: Array<Map<number, Block>>,
	tip: Tip,
	getBlockHash: (height: number) => Promise<string>,
): Promise<number | undefined> {
	let forkHeight: number | undefined
	const drop = (height: number) => {
		for (const cache of caches) cache.delete(height)
		forkHeight = forkHeight === undefined ? height : Math.min(forkHeight, height)
	}

	// Compares every cached copy at `height` against the active chain's hash
	const check = (height: number, hash: string): 'absent' | 'ok' | 'stale' => {
		let found = false
		for (const cache of caches) {
			const block = cache.get(height)
			if (!block) continue
			if (block.hash !== hash) return 'stale'
			found = true
		}
		return found ? 'ok' : 'absent'
	}

	// The chain got shorter (e.g. invalidateblock): nothing above the tip exists
	for (const cache of caches) {
		for (const height of cache.keys()) if (height > tip.height) drop(height)
	}

	// A different block is cached at the tip's own height
	if (check(tip.height, tip.hash) === 'stale') drop(tip.height)

	// Walk down while the cached blocks disagree with the tip's ancestry. Block
	// hashes commit to their ancestors, so the first match means everything
	// below it is on the active chain too.
	const isCached = (height: number) => caches.some((cache) => cache.has(height))
	let height = tip.height - 1
	let expected = tip.previousblockhash
	while (expected !== undefined && check(height, expected) === 'stale') {
		drop(height)
		height--
		expected = height >= 0 && isCached(height) ? await getBlockHash(height) : undefined
	}

	return forkHeight
}
