import assert from 'node:assert/strict'
import {test} from 'node:test'

import {
	createGridLoader,
	transactionGrid,
	transactionWeights,
} from '../apps/backend/src/modules/blocks/transaction-grid.ts'

// Serialized fixtures only exercise framing and lengths. No script validation.
const zeros = (bytes) => '00'.repeat(bytes)
const header = zeros(80)
const input = zeros(36) + '02abcd' + zeros(4)
const output = zeros(8) + '0151'
const legacy = '01000000' + '01' + input + '01' + output + zeros(4)
const sparse = header + '01' + legacy

test('legacy and witness weights match base size × 4 plus witness size', () => {
	// Two inputs, an empty witness stack and a stack with two items.
	const witness = '00' + '02' + '00' + 'fdfd00' + zeros(253)
	const segwit = '02000000' + '0001' + '02' + input.repeat(2) + '01' + output + witness + zeros(4)
	const block = header + '03' + legacy + segwit + legacy
	assert.deepEqual([...transactionWeights(block)], [63 * 4, 106 * 4 + 2 + 259, 63 * 4])
})

test('walks multi-byte transaction counts and large scripts without decoding their contents', () => {
	const script = 'fe00000100' + zeros(65536)
	const large = '01000000' + '01' + input + '01' + zeros(8) + script + zeros(4)
	const block = header + 'fdfd00' + legacy.repeat(252) + large
	const weights = [...transactionWeights(block)]
	assert.equal(weights.length, 253)
	assert.equal(weights.at(-1), (63 - 2 + 5 + 65536) * 4)
})

test('invalid framing cannot produce a partial grid', () => {
	for (const hex of [
		sparse.slice(0, -2),
		sparse + '00',
		sparse + 'x',
		header + '00',
		header + 'ff',
		header + '01' + zeros(5) + '02',
	]) {
		assert.throws(() => transactionGrid(transactionWeights(hex)))
	}
})

test('small blocks still get one cell and larger blocks retain the live grid sizing', () => {
	assert.deepEqual(transactionGrid([]), [])
	assert.deepEqual(transactionGrid(transactionWeights(sparse)), [{size: 1, numberOfBlocks: 1}])
	assert.deepEqual(transactionGrid([4000, 2000, 30000, 87000]), [
		{size: 1, numberOfBlocks: 1},
		{size: 2, numberOfBlocks: 1},
		{size: 3, numberOfBlocks: 1},
	])
})

const connected = () => false

test('reads one raw block at a time, coalesces duplicates and skips requests abandoned in the queue', async () => {
	const calls = []
	const gate = Promise.withResolvers()
	const load = createGridLoader(async (hash) => {
		calls.push(hash)
		await gate.promise
		return sparse
	})
	let gone = false
	const first = load('a', connected)
	const duplicate = load('a', connected)
	const stale = load('b', () => gone)
	const last = load('c', connected)
	gone = true
	assert.deepEqual(calls, ['a'])
	gate.resolve()
	assert.deepEqual(await first, {transactionGrid: [{size: 1, numberOfBlocks: 1}], size: sparse.length / 2})
	assert.deepEqual(await first, await duplicate)
	assert.equal(await stale, undefined)
	await last
	assert.deepEqual(calls, ['a', 'c'])
})

test('only successful grids are cached, with the least recently used hash evicted first', async () => {
	const calls = []
	const load = createGridLoader(async (hash) => {
		calls.push(hash)
		if (calls.length === 1) throw new Error('Block not available')
		return sparse
	}, 2)
	await assert.rejects(load('a', connected), /Block not available/)
	for (const hash of ['a', 'b', 'a', 'c', 'a', 'b']) await load(hash, connected)
	assert.deepEqual(calls, ['a', 'a', 'b', 'c', 'b'])
})

test('a stalled node cannot build up an unbounded backlog of grid reads', async () => {
	const gate = Promise.withResolvers()
	const load = createGridLoader(() => gate.promise)
	const active = load('first', connected)
	const queued = Array.from({length: 24}, (_, i) => load(String(i), connected))
	await assert.rejects(load('overflow', connected), {statusCode: 503})
	gate.resolve(sparse)
	await Promise.all([active, ...queued])
})
