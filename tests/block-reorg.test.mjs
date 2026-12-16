import assert from 'node:assert/strict'
import {test} from 'node:test'

import {dropReorgedBlocks} from '../apps/backend/src/modules/blocks/reorg.ts'

// A chain is a list of hashes indexed by height, e.g. chain('a', 4) -> a0..a3
const chain = (prefix, length) => Array.from({length}, (_, height) => `${prefix}${height}`)
const cacheOf = (hashes, from = 0) => new Map(hashes.slice(from).map((hash, i) => [from + i, {height: from + i, hash}]))
const tipOf = (hashes, height) => ({height, hash: hashes[height], previousblockhash: hashes[height - 1]})

// Core's getblockhash for the active chain, recording every call
function core(active) {
	const calls = []
	const getBlockHash = async (height) => {
		calls.push(height)
		return active[height]
	}
	return {calls, getBlockHash}
}

test('a tip that builds on the cached chain changes nothing and costs no RPC calls', async () => {
	const active = chain('a', 6)
	const cache = cacheOf(active.slice(0, 5))
	const {calls, getBlockHash} = core(active)
	assert.equal(await dropReorgedBlocks([cache], tipOf(active, 5), getBlockHash), undefined)
	assert.equal(cache.size, 5)
	assert.deepEqual(calls, [])
})

test('a one-block reorg drops the orphaned block below the new tip', async () => {
	// Cached a0..a4; Core switched to b4, b5 on top of a3 and only announced b5
	const old = chain('a', 5)
	const active = [...old.slice(0, 4), 'b4', 'b5']
	const cache = cacheOf(old)
	const {calls, getBlockHash} = core(active)
	assert.equal(await dropReorgedBlocks([cache], tipOf(active, 5), getBlockHash), 4)
	assert.deepEqual([...cache.keys()], [0, 1, 2, 3])
	assert.deepEqual(calls, [3])
})

test('a deeper reorg is dropped from every cache', async () => {
	const old = chain('a', 30)
	const active = [...old.slice(0, 26), 'b26', 'b27', 'b28', 'b29', 'b30']
	const hot = cacheOf(old, 20)
	const history = cacheOf(old.slice(0, 27), 22)
	const {getBlockHash} = core(active)
	assert.equal(await dropReorgedBlocks([hot, history], tipOf(active, 30), getBlockHash), 26)
	assert.equal(Math.max(...hot.keys()), 25)
	assert.equal(Math.max(...history.keys()), 25)
	assert.equal(hot.get(25).hash, 'a25')
})

test('a stale copy in either cache counts as a reorg', async () => {
	const old = chain('a', 5)
	const active = [...old.slice(0, 4), 'b4', 'b5']
	const hot = cacheOf(active.slice(0, 5)) // already holds b4
	const history = new Map([[4, {height: 4, hash: 'a4'}]])
	const {getBlockHash} = core(active)
	assert.equal(await dropReorgedBlocks([hot, history], tipOf(active, 5), getBlockHash), 4)
	assert.equal(hot.has(4), false)
	assert.equal(history.has(4), false)
})

test('a shorter chain drops blocks above the tip and a replaced block at it', async () => {
	// Cached a0..a6; a5 and a6 were invalidated and b5 mined on top of a4
	const old = chain('a', 7)
	const active = [...old.slice(0, 5), 'b5']
	const cache = cacheOf(old)
	const {getBlockHash} = core(active)
	assert.equal(await dropReorgedBlocks([cache], tipOf(active, 5), getBlockHash), 5)
	assert.deepEqual([...cache.keys()], [0, 1, 2, 3, 4])
})

test('the walk stops at the first height with nothing cached', async () => {
	const old = chain('a', 6)
	const active = [...old.slice(0, 2), 'b2', 'b3', 'b4', 'b5', 'b6']
	const cache = cacheOf(old)
	cache.delete(3)
	const {calls, getBlockHash} = core(active)
	assert.equal(await dropReorgedBlocks([cache], tipOf(active, 6), getBlockHash), 4)
	assert.deepEqual(calls, [4])
})

test('a reorg back to the genesis block terminates', async () => {
	const old = chain('a', 3)
	const active = ['a0', 'b1', 'b2', 'b3']
	const cache = cacheOf(old)
	const {getBlockHash} = core(active)
	assert.equal(await dropReorgedBlocks([cache], tipOf(active, 3), getBlockHash), 1)
	assert.deepEqual([...cache.keys()], [0])
})
