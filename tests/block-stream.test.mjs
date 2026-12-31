import assert from 'node:assert/strict'
import {setImmediate as flush} from 'node:timers/promises'
import {test} from 'node:test'
import {QueryClient, QueryObserver} from '@tanstack/react-query'

import {
	blockPageKey,
	blockPageStart,
	blockStreamHandlers,
	refreshIncompleteBlockPages,
} from '../apps/ui/src/lib/block-stream.ts'

const block = (height) => ({height, hash: `block-${height}`})
const event = (height) => ({data: JSON.stringify(block(height))})

function fixture(t) {
	const qc = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: Infinity, staleTime: Infinity}}})
	t.after(() => qc.clear())
	return {qc, handlers: blockStreamHandlers(qc)}
}

function watch(t, qc, key, queryFn, initialData) {
	const observer = new QueryObserver(qc, {queryKey: key, queryFn, initialData})
	const stop = observer.subscribe(() => {})
	t.after(stop)
	return observer
}

test('connection restores missed blocks for every active cache and marks inactive caches stale', async (t) => {
	const {qc, handlers} = fixture(t)
	const home = ['rpc', 'blocks', 5]
	const insights = ['rpc', 'blocks', 200]
	const inactive = ['rpc', 'blocks', 100]
	watch(t, qc, home, async () => [block(2), block(3)], [block(0), block(1)])
	watch(t, qc, insights, async () => [block(0), block(1), block(2), block(3)], [block(0), block(1)])
	qc.setQueryData(inactive, [block(0), block(1)])
	handlers.onOpen()
	await flush()
	assert.deepEqual(qc.getQueryData(home), [block(2), block(3)])
	assert.equal(qc.getQueryData(insights).at(-1).height, 3)
	assert.equal(qc.getQueryState(inactive).isInvalidated, true)
})

test('live blocks retain ordering, cache size and duplicate suppression', (t) => {
	const {qc, handlers} = fixture(t)
	const key = ['rpc', 'blocks', 5]
	qc.setQueryData(key, [block(1), block(2), block(3)])
	handlers.onMessage(event(4))
	handlers.onMessage(event(4))
	assert.deepEqual(qc.getQueryData(key), [block(2), block(3), block(4)])
	handlers.onMessage({data: 'invalid json'})
	assert.deepEqual(qc.getQueryData(key), [block(2), block(3), block(4)])
})

for (const initialData of [undefined, [block(0), block(1)]]) {
	test(`a live block during ${initialData ? 'catch-up' : 'initial load'} cannot be overwritten by an older response`, async (t) => {
		const {qc, handlers} = fixture(t)
		const key = ['rpc', 'blocks', 5]
		const responses = []
		watch(t, qc, key, () => new Promise((resolve) => responses.push(resolve)), initialData)
		handlers.onOpen()
		await flush()
		assert.equal(responses.length, 1)
		handlers.onMessage(event(3))
		await flush()
		assert.equal(responses.length, 2)
		responses[1]([block(1), block(2), block(3)])
		await flush()
		responses[0]([block(0), block(1), block(2)])
		await flush()
		assert.deepEqual(qc.getQueryData(key), [block(1), block(2), block(3)])
	})
}

test('a live block marks only its own history page stale, without rewriting page data', (t) => {
	const {qc, handlers} = fixture(t)
	const own = blockPageKey(blockPageStart(26))
	const other = blockPageKey(blockPageStart(0))
	qc.setQueryData(own, [block(25)])
	qc.setQueryData(other, [block(0), block(1)])
	handlers.onMessage(event(26))
	assert.equal(qc.getQueryState(own).isInvalidated, true)
	assert.equal(qc.getQueryState(other).isInvalidated, false)
	assert.deepEqual(qc.getQueryData(own), [block(25)])
	assert.deepEqual(qc.getQueryData(other), [block(0), block(1)])
})

test('connection restores blocks missed by a history page on screen', async (t) => {
	const {qc, handlers} = fixture(t)
	const key = blockPageKey(blockPageStart(25))
	watch(t, qc, key, async () => [block(25), block(26), block(27)], [block(25)])
	handlers.onOpen()
	await flush()
	assert.deepEqual(qc.getQueryData(key), [block(25), block(26), block(27)])
})

test('reconnecting leaves history pages off screen to their coverage check', async (t) => {
	const {qc, handlers} = fixture(t)
	const key = blockPageKey(blockPageStart(0))
	qc.setQueryData(key, [block(0), block(1)])
	handlers.onOpen()
	await flush()
	assert.equal(qc.getQueryState(key).isInvalidated, false)
})

test('a reorg refreshes tip lists and history pages from the fork up, without rewriting caches', async (t) => {
	const {qc, handlers} = fixture(t)
	const tip = ['rpc', 'blocks', 5]
	const below = blockPageKey(blockPageStart(10))
	const fork = blockPageKey(blockPageStart(30))
	const above = blockPageKey(blockPageStart(55))
	qc.setQueryData(tip, [block(29), block(30)])
	qc.setQueryData(below, [block(25)])
	qc.setQueryData(fork, [block(30)])
	qc.setQueryData(above, [block(55)])
	handlers.onMessage({data: JSON.stringify({type: 'reorg', forkHeight: 30})})
	await flush()
	assert.equal(qc.getQueryState(tip).isInvalidated, true)
	assert.equal(qc.getQueryState(below).isInvalidated, false)
	assert.equal(qc.getQueryState(fork).isInvalidated, true)
	assert.equal(qc.getQueryState(above).isInvalidated, true)
	assert.deepEqual(qc.getQueryData(tip), [block(29), block(30)])
})

test('a reorg supersedes initial fetches for the tip and affected pages only', async (t) => {
	const {qc, handlers} = fixture(t)
	const tip = ['rpc', 'blocks', 5]
	const fork = blockPageKey(blockPageStart(30))
	const below = blockPageKey(blockPageStart(10))
	const old = Promise.withResolvers()
	const replacement = {...block(30), hash: 'replacement'}
	let response = old.promise
	watch(t, qc, tip, () => response)
	watch(t, qc, fork, () => response)
	const fetchBelow = t.mock.fn(async () => {
		await old.promise
		return [block(10)]
	})
	watch(t, qc, below, fetchBelow)

	response = Promise.resolve([replacement])
	handlers.onMessage({data: JSON.stringify({type: 'reorg', forkHeight: 30})})
	await flush()
	old.resolve([block(30)])
	await flush()
	assert.deepEqual(qc.getQueryData(fork), [replacement])
	assert.deepEqual(qc.getQueryData(tip), [replacement])
	assert.deepEqual(qc.getQueryData(below), [block(10)])
	assert.equal(fetchBelow.mock.callCount(), 1)
})

test('malformed reorg messages are ignored', async (t) => {
	const {qc, handlers} = fixture(t)
	const key = ['rpc', 'blocks', 5]
	qc.setQueryData(key, [block(1)])
	handlers.onMessage({data: JSON.stringify({type: 'reorg'})})
	handlers.onMessage({data: JSON.stringify({type: 'something-else', forkHeight: 0})})
	await flush()
	assert.equal(qc.getQueryState(key).isInvalidated, false)
	assert.deepEqual(qc.getQueryData(key), [block(1)])
})

test('a page on screen that falls behind the polled height is refetched', async (t) => {
	// Catch-up: the height advances with no WebSocket block to invalidate the page
	const {qc} = fixture(t)
	const tipPage = blockPageKey(25)
	const fullPage = blockPageKey(0)
	const full = Array.from({length: 25}, (_, height) => block(height))
	watch(t, qc, tipPage, async () => [block(25), block(26), block(27)], [block(25)])
	qc.setQueryData(fullPage, full)
	assert.equal(refreshIncompleteBlockPages(qc, [0, 25], 27), true)
	await flush()
	assert.deepEqual(qc.getQueryData(tipPage), [block(25), block(26), block(27)])
	assert.equal(qc.getQueryState(fullPage).isInvalidated, false)
	assert.equal(refreshIncompleteBlockPages(qc, [0, 25], 27), false)
})

test('a page left partial when catch-up crossed into the next page is refetched', (t) => {
	const {qc} = fixture(t)
	qc.setQueryData(blockPageKey(0), [block(0), block(1)])
	assert.equal(refreshIncompleteBlockPages(qc, [0], 30), true)
	assert.equal(qc.getQueryState(blockPageKey(0)).isInvalidated, true)
})

test('pages that are loading or already being refreshed are left alone', async (t) => {
	const {qc, handlers} = fixture(t)
	let fetches = 0
	const key = blockPageKey(25)
	watch(
		t,
		qc,
		key,
		async () => {
			fetches++
			return [block(25), block(26)]
		},
		[block(25)],
	)
	handlers.onMessage(event(26))
	assert.equal(refreshIncompleteBlockPages(qc, [25, 50], 26), false)
	await flush()
	assert.equal(fetches, 1)
})
