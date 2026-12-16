import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import {registerHooks} from 'node:module'
import {after, test} from 'node:test'
import fse from 'fs-extra'

// The backend is imported from its TypeScript sources, which import each other as .js and the settings lib as #settings
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === '#settings') specifier = new URL('../libs/settings/index.ts', import.meta.url).href
		else if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts'))
			specifier = specifier.replace(/\.js$/, '.ts')
		return nextResolve(specifier, context)
	},
})

// The data directories are read from the environment when the backend is imported
const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'umbrel-bitcoin-test-'))
process.env.BITCOIN_DIR = path.join(dir, 'bitcoin')
process.env.APP_STATE_DIR = path.join(dir, 'app')
after(() => fse.remove(dir))

const {SETTINGS_JSON, UMBREL_BITCOIN_CONF, BITCOIN_CONF, ensureDirs} = await import('../apps/backend/src/lib/paths.ts')
const {writeAllWithBackup} = await import('../apps/backend/src/modules/config/fs-helpers.ts')
const {ensureConfig, updateConfig} = await import('../apps/backend/src/modules/config/config.ts')
const {bitcoind} = await import('../apps/backend/src/modules/bitcoind/bitcoind.ts')

await ensureDirs()
await ensureConfig()

const configFiles = [SETTINGS_JSON, UMBREL_BITCOIN_CONF, BITCOIN_CONF]
const read = (files) => Promise.all(files.map((file) => fse.readFile(file, 'utf8')))
const tmpFiles = async (dir) => (await fse.readdir(dir)).filter((name) => name.endsWith('.tmp'))
const mockRestart = (t, restart = async () => {}) => t.mock.method(bitcoind, 'restart', restart).mock

async function twoFiles(t) {
	const dir = await fse.mkdtemp(path.join(os.tmpdir(), 'umbrel-bitcoin-test-'))
	t.after(() => fse.remove(dir))
	const files = [path.join(dir, 'a'), path.join(dir, 'b')]
	await fse.writeFile(files[0], 'old a')
	return {dir, files}
}

test('writeAllWithBackup changes no file when one of them cannot be written', async (t) => {
	const {dir, files} = await twoFiles(t)
	const unwritable = path.join(dir, 'missing', 'b')
	await assert.rejects(
		writeAllWithBackup([
			{filePath: files[0], contents: 'new a'},
			{filePath: unwritable, contents: 'new b'},
		]),
		{code: 'ENOENT'},
	)
	assert.deepEqual(await read([files[0]]), ['old a'])
	assert.deepEqual(await tmpFiles(dir), [])
})

test('writeAllWithBackup puts back the files already renamed when a later rename fails', async (t) => {
	const {dir, files} = await twoFiles(t)
	// A tmp file cannot be renamed over a directory
	await fse.ensureDir(files[1])
	await assert.rejects(
		writeAllWithBackup([
			{filePath: path.join(dir, 'new'), contents: 'new'},
			{filePath: files[0], contents: 'new a'},
			{filePath: files[1], contents: 'new b'},
		]),
	)
	assert.deepEqual(await read([files[0]]), ['old a'])
	assert.equal(await fse.pathExists(path.join(dir, 'new')), false)
	assert.deepEqual(await tmpFiles(dir), [])
})

test('updateConfig writes nothing and does not restart when the settings are invalid', async (t) => {
	const restart = mockRestart(t)
	const before = await read(configFiles)
	await assert.rejects(updateConfig({settings: {dbcache: 1}, customOptions: 'reindex=1'}), {name: 'ZodError'})
	assert.deepEqual(await read(configFiles), before)
	assert.equal(restart.callCount(), 0)
})

test('updateConfig writes nothing and does not restart when a file cannot be written', async (t) => {
	const restart = mockRestart(t)
	const before = await read(configFiles)
	// The backup of bitcoin.conf cannot be written over a directory
	await fse.remove(`${BITCOIN_CONF}.bak`)
	await fse.ensureDir(`${BITCOIN_CONF}.bak`)
	t.after(() => fse.remove(`${BITCOIN_CONF}.bak`))
	await assert.rejects(updateConfig({settings: {dbcache: 500}, customOptions: 'reindex=1'}))
	assert.deepEqual(await read(configFiles), before)
	assert.equal(restart.callCount(), 0)
})

test('updateConfig keeps the custom options and does not restart when bitcoin.conf cannot be read', async (t) => {
	const restart = mockRestart(t)
	await updateConfig({customOptions: 'maxmempool=305'})
	restart.resetCalls()
	const before = await read(configFiles)
	// A settings-only save reads bitcoin.conf to keep the custom options in it
	const readFile = fse.readFile
	t.mock.method(fse, 'readFile', (file, ...args) =>
		file === BITCOIN_CONF
			? Promise.reject(Object.assign(new Error('read failed'), {code: 'EIO'}))
			: readFile(file, ...args),
	)
	await assert.rejects(updateConfig({settings: {dbcache: 505}}), {code: 'EIO'})
	t.mock.restoreAll()
	assert.deepEqual(await read(configFiles), before)
	assert.equal(restart.callCount(), 0)
})

for (const [name, update] of [
	['overrides only', {customOptions: 'maxmempool=310\r\n\n'}],
	['settings only', {settings: {dbcache: 610}}],
	['both', {settings: {dbcache: 620}, customOptions: 'maxmempool=320'}],
]) {
	test(`updateConfig restarts bitcoind exactly once: ${name}`, async (t) => {
		const restart = mockRestart(t)
		const [settingsBefore] = await read(configFiles)
		const saved = await updateConfig(update)
		assert.equal(restart.callCount(), 1)
		const [settings, umbrelConf, conf] = await read(configFiles)
		if (update.customOptions) {
			assert.equal(saved.customOptions, update.customOptions.trimEnd())
			assert.ok(conf.endsWith(`\n${saved.customOptions}\n`))
		}
		if (update.settings) {
			assert.equal(JSON.parse(settings).dbcache, update.settings.dbcache)
			assert.ok(umbrelConf.includes(`dbcache=${update.settings.dbcache}\n`))
		} else {
			assert.equal(settings, settingsBefore)
			assert.equal(saved.settings, undefined)
		}
	})
}

test('updateConfig says the changes were saved when bitcoind fails to restart', async (t) => {
	const restart = mockRestart(t, async () => {
		throw new Error('boom')
	})
	await assert.rejects(updateConfig({settings: {dbcache: 630}, customOptions: 'maxmempool=330'}), {
		message: 'Your changes were saved, but Bitcoin Core failed to restart: boom',
	})
	assert.equal(restart.callCount(), 1)
	const [settings, , conf] = await read(configFiles)
	assert.equal(JSON.parse(settings).dbcache, 630)
	assert.ok(conf.endsWith('\nmaxmempool=330\n'))
})
