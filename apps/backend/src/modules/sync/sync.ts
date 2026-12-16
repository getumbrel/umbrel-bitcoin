import {rpcClient} from '../bitcoind/rpc-client.js'

import type {SyncStatus} from '#types'

export async function syncStatus(): Promise<SyncStatus> {
	const info = await rpcClient.command<{
		verificationprogress: number
		initialblockdownload: boolean
		blocks: number
		headers: number
		pruneheight?: number
	}>('getblockchaininfo')
	return {
		syncProgress: info.verificationprogress,
		isInitialBlockDownload: info.initialblockdownload,
		blockHeight: info.blocks,
		validatedHeaderHeight: info.headers,
		pruneHeight: info.pruneheight ?? 0,
	}
}
