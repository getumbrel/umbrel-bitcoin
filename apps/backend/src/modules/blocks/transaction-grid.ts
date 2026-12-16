import PQueue from 'p-queue'

import type {Block} from '#types'

// Compute the same 20×20 grid for live blocks (decoded by Core) and history
// (weights only). A cell is 10,000 weight units, so even a whole early block
// can round to zero. Reserve [] for blocks whose grid hasn't been loaded.
export function transactionGrid(weights: Iterable<number>): Block['transactionGrid'] {
	const gridSize = 20
	const TOTAL_BLOCK_SIZE = 4_000_000

	const squareSizes = Array.from({length: gridSize}, (_, i) => i + 1).map((size) => ({
		size,
		totalWeight: 0,
		numberOfBlocks: 0,
	}))

	let hasTransactions = false
	for (const weight of weights) {
		hasTransactions = true
		const txPercentageOfBlock = weight / TOTAL_BLOCK_SIZE
		for (const chunk of squareSizes) {
			const chunkPercentageOfGrid = Math.pow(chunk.size / gridSize, 2)
			if (txPercentageOfBlock < chunkPercentageOfGrid) {
				chunk.totalWeight += weight
				break
			}
		}
	}

	for (const chunk of squareSizes) {
		const chunkPercentageOfGrid = Math.pow(chunk.size / gridSize, 2)
		const chunkPercentageOfBlock = chunk.totalWeight / TOTAL_BLOCK_SIZE
		const numberOfBlocks = Math.round(chunkPercentageOfBlock / chunkPercentageOfGrid)
		chunk.numberOfBlocks = numberOfBlocks
	}

	const grid = squareSizes
		.filter((chunk) => chunk.numberOfBlocks > 0)
		.map(({size, numberOfBlocks}) => ({size, numberOfBlocks}))
	if (!grid.length && hasTransactions) return [{size: 1, numberOfBlocks: 1}]
	return grid
}

// Core has already validated the block. Walk its serialization once, skipping
// scripts and witness items by length without materializing any transactions.
export function* transactionWeights(hex: string): Generator<number> {
	const block = Buffer.from(hex, 'hex')
	if (block.length * 2 !== hex.length) throw new Error('Invalid block hex')
	let offset = 80 // block header

	function skip(bytes: number) {
		offset += bytes
		if (offset > block.length) throw new Error('Truncated block')
	}

	function compactSize() {
		const prefix = block.readUInt8(offset++)
		if (prefix < 253) return prefix
		// Nothing in a block can have a length that needs a 64-bit CompactSize.
		if (prefix === 255) throw new Error('Invalid block length')
		const bytes = prefix === 253 ? 2 : 4
		const size = block.readUIntLE(offset, bytes)
		offset += bytes
		return size
	}

	const count = compactSize()
	if (!count) throw new Error('Missing coinbase')
	for (let tx = 0; tx < count; tx++) {
		const start = offset
		skip(4) // version
		const hasWitness = block[offset] === 0
		if (hasWitness) {
			if (block[offset + 1] !== 1) throw new Error('Unknown transaction flags')
			skip(2) // marker and flag
		}
		const inputs = compactSize()
		for (let i = 0; i < inputs; i++) {
			skip(36) // outpoint
			skip(compactSize()) // scriptSig
			skip(4) // sequence
		}
		const outputs = compactSize()
		for (let i = 0; i < outputs; i++) {
			skip(8) // value
			skip(compactSize()) // scriptPubKey
		}

		const witnessStart = offset
		if (hasWitness) {
			for (let i = 0; i < inputs; i++) {
				const items = compactSize()
				for (let j = 0; j < items; j++) skip(compactSize())
			}
		}
		const witnessBytes = hasWitness ? offset - witnessStart + 2 : 0 // includes marker and flag
		skip(4) // locktime
		// Base bytes weigh four units each, witness bytes just one.
		yield (offset - start - witnessBytes) * 4 + witnessBytes
	}
	if (offset !== block.length) throw new Error('Trailing block data')
}

const MAX_PENDING_GRIDS = 24

// One historical block read at a time across tabs. Only the compact result is
// cached, by hash so a replacement at the same height can't inherit its grid.
export function createGridLoader(readBlock: (hash: string) => Promise<string>, capacity = 512) {
	const queue = new PQueue({concurrency: 1})
	const cache = new Map<string, Pick<Block, 'transactionGrid' | 'size'>>()

	return async (hash: string, disconnected: () => boolean) => {
		const cached = cache.get(hash)
		if (cached) {
			cache.delete(hash)
			cache.set(hash, cached)
			return cached
		}

		if (queue.size >= MAX_PENDING_GRIDS) {
			throw Object.assign(new Error('Too many pending block grids'), {statusCode: 503})
		}
		return queue.add(async () => {
			// Skip abandoned work before touching Core. Let a read already in
			// progress finish so rapid scrolling never frees its slot early.
			if (disconnected()) return
			const existing = cache.get(hash)
			if (existing) return existing // a concurrent request just filled it

			const hex = await readBlock(hash)
			// getblockstats excludes the coinbase and reports 0 B for early blocks.
			const grid = {transactionGrid: transactionGrid(transactionWeights(hex)), size: hex.length / 2}
			cache.set(hash, grid)
			if (cache.size > capacity) cache.delete(cache.keys().next().value!)
			return grid
		})
	}
}
