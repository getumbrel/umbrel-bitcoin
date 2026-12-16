// TODO: break out some config-helpers into a separate file

import path from 'node:path'
import {createHmac, randomBytes} from 'node:crypto'
import fse from 'fs-extra'
import {z} from 'zod'
import {writeWithBackup, writeAllWithBackup} from './fs-helpers.js'

import {BITCOIN_DIR, SETTINGS_JSON, UMBREL_BITCOIN_CONF, BITCOIN_CONF} from '../../lib/paths.js'
import {restart} from '../bitcoind/bitcoind.js'
import {
	DefaultValuesForVersion,
	LATEST,
	resolveVersion,
	schemaForVersion,
	settingsMetadataForVersion,
	type SettingsSchema,
	type SelectedVersion,
} from '#settings'
import {migrateLegacyConfig} from './migration.js'

const BITCOIN_CONF_INCLUDE_LINE = `includeconf=${path.basename(UMBREL_BITCOIN_CONF)}`

const BITCOIN_CONF_BANNER = [
	'# Load additional configuration file, relative to the data directory.',
	BITCOIN_CONF_INCLUDE_LINE,
].join('\n')

// Keys that should NOT be written to bitcoin.conf
const NON_BITCOIN_CONF_KEYS = new Set<keyof SettingsSchema>(['version', 'ipc'])

// In-memory cache of the current settings
// We update this cache with the latest settings every time we update the settings.json file
let cachedSettings: SettingsSchema | undefined

// Merge user JSON with version-specific defaults & validate
// No deep merge is needed here because our settings structure is flat
function mergeWithDefaults(partial: Partial<SettingsSchema>): SettingsSchema {
	const selectedVersion = ((partial as {version?: SelectedVersion})?.version ?? LATEST) as SelectedVersion
	const resolvedVersion = resolveVersion(selectedVersion)
	const defaults = DefaultValuesForVersion(resolvedVersion) as Record<string, unknown>
	return {...defaults, ...partial} as SettingsSchema
}

// Keep only keys valid for the selected Bitcoin Core version.
// Our zod schema is `.passthrough()` (to avoid UX issues during version switches),
// so stale/unknown keys could otherwise survive frontend validation. This filter ensures we only
// persist settings that exist for the resolved Core version.
function filterSettingsForVersion(
	input: Record<string, unknown>,
	selectedVersion: SelectedVersion,
): Record<string, unknown> {
	const resolvedVersion = resolveVersion(selectedVersion)
	const allowedKeys = new Set(Object.keys(settingsMetadataForVersion(resolvedVersion)))
	const filteredSettings: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(input)) {
		if (allowedKeys.has(key)) filteredSettings[key] = value
	}
	return filteredSettings
}

// Apply rules that depend on other settings before we write to disk
function applyDerivedSettings(settings: SettingsSchema): SettingsSchema {
	const newSettings = {...settings}
	// If Peer Block Filters is on -> Block Filter Index must also be on
	if (newSettings['peerblockfilters']) newSettings['blockfilterindex'] = true

	// If prune > 0 -> incompatible transaction indexes must be off
	if (newSettings['prune'] > 0) {
		newSettings['txindex'] = false
		if ('txospenderindex' in newSettings) newSettings['txospenderindex'] = false
	}

	// If proxy is on, but onlynet doesn't include clearnet and tor -> disable proxy
	if (
		newSettings['proxy'] &&
		(!newSettings['onlynet'].includes('clearnet') || !newSettings['onlynet'].includes('tor'))
	) {
		newSettings['proxy'] = false
	}

	// Private broadcast requires at least one privacy network for outgoing connections
	if (
		newSettings['privatebroadcast'] &&
		!newSettings['onlynet'].includes('tor') &&
		!newSettings['onlynet'].includes('i2p')
	) {
		newSettings['privatebroadcast'] = false
	}

	return newSettings
}

// Load from disk -> merge defaults -> validate. */
async function loadAndValidateSettings(): Promise<SettingsSchema> {
	const partial = (await fse.readJson(SETTINGS_JSON).catch(() => ({}))) as Partial<SettingsSchema> & {version?: string}

	// If we're in dev and no settings.json exists yet (e.g., first run), use the DEFAULT_CHAIN override if set (allows us to start in regtest)
	if (!('chain' in partial) && process.env['DEFAULT_CHAIN']) {
		;(partial as Record<string, unknown>)['chain'] = process.env['DEFAULT_CHAIN']
	}

	const selectedVersion = (partial?.version as SelectedVersion) ?? LATEST
	const merged = mergeWithDefaults(partial)
	const filtered = filterSettingsForVersion(merged as Record<string, unknown>, selectedVersion)
	return schemaForVersion(selectedVersion).parse(filtered) as SettingsSchema
}

// Writes out each setting as a line in the umbrel-bitcoin.conf file
// Handles multiple settings with the same key (onlynet, listen)
function generateBaseConfLines(settings: SettingsSchema): string[] {
	const lines: string[] = []

	for (const key of Object.keys(settings) as (keyof SettingsSchema)[]) {
		const value = settings[key]

		// Skip settings that should not be written to bitcoin.conf (e.g, bitcoin core version)
		if (NON_BITCOIN_CONF_KEYS.has(key)) continue

		switch (key) {
			// "onlynet": turn each named network into one or more "onlynet=..." lines
			case 'onlynet': {
				const nets = value as string[]
				const map: Record<string, string[]> = {
					clearnet: ['onlynet=ipv4', 'onlynet=ipv6'],
					tor: ['onlynet=onion'],
					i2p: ['onlynet=i2p'],
				}
				for (const n of nets) {
					if (map[n]) {
						lines.push(...map[n])
					}
				}
				break
			}

			// "listen": turn on clearnet, tor, and i2p listeners
			case 'listen': {
				const nets = value as string[]
				const flag = (enabled: boolean) => (enabled ? 1 : 0)
				// We always set listen=1 no matter what so that internal apps like Electrs can connect
				// A user would not accept incoming clearnet connections unless they explicitely port forward from their router
				lines.push('listen=1')
				lines.push(`listenonion=${flag(nets.includes('tor'))}`)
				lines.push(`i2pacceptincoming=${flag(nets.includes('i2p'))}`)
				break
			}

			// Core treats asmap=0 as a filename, so omit the option when disabled
			case 'asmap': {
				if (value) lines.push('asmap=1')
				break
			}

			// All other keys → default "key=value" (boolean→0|1, number/string as is)
			default: {
				if (typeof value === 'boolean') {
					lines.push(`${key}=${value ? 1 : 0}`)
				} else if (typeof value === 'number' || typeof value === 'string') {
					lines.push(`${key}=${value}`)
				}
				break
			}
		}
	}

	return lines
}

// HANDLERS FOR SPECIFIC SETTINGS

// If "proxy" is true, set proxy=<tor-proxy-ip>:<tor-proxy-port>
function handleTorProxy(lines: string[], settings: SettingsSchema): string[] {
	// Remove any existing "proxy=" lines first
	const withoutProxy = lines.filter((line) => !line.startsWith('proxy='))
	if (settings['proxy']) {
		withoutProxy.push(`proxy=${process.env['TOR_HOST']}:${process.env['TOR_SOCKS_PORT']}`)
	}
	return withoutProxy
}

function handleTor(lines: string[], settings: SettingsSchema): string[] {
	const torOut = settings['onlynet'].includes('tor')
	const torIn = settings['listen'].includes('tor')

	if (torOut || torIn) {
		lines = lines.filter((l) => !l.startsWith('onion='))
		lines.push(`onion=${process.env['TOR_HOST']}:${process.env['TOR_SOCKS_PORT']}`)
	}
	if (torIn) {
		lines = lines.filter((l) => !l.startsWith('torcontrol='))
		lines.push(
			`torcontrol=${process.env['TOR_HOST']}:${process.env['TOR_CONTROL_PORT']}`,
			`torpassword=${process.env['TOR_CONTROL_PASSWORD']}`,
		)
	}
	return lines
}

function handleI2P(lines: string[], settings: SettingsSchema): string[] {
	const i2pOut = settings['onlynet'].includes('i2p')
	const i2pIn = settings['listen'].includes('i2p')

	if (i2pOut || i2pIn) {
		lines = lines.filter((l) => !l.startsWith('i2psam='))
		lines.push(`i2psam=${process.env['I2P_HOST']}:${process.env['I2P_SAM_PORT']}`)
	}
	return lines
}

function handlePruneConversion(lines: string[], settings: SettingsSchema): string[] {
	// if prune > 0 convert from GB to MiB (1 GB = 953.674 MiB)
	if (settings['prune'] > 0) {
		lines = lines.filter((l) => !l.startsWith('prune='))
		lines.push(`prune=${Math.round(settings['prune'] * 953.674)}`)
	}
	return lines
}

// Converts fee rates from sat/vB (UI and settings.json) to BTC/kvB (bitcoin.conf)
function handleFeeRateConversion(lines: string[], settings: SettingsSchema): string[] {
	const convertSatPerVbToBtcPerKb = (satPerVb: number): string => (satPerVb * 1e-5).toFixed(8)

	const updatedLines = lines.filter(
		(l) => !l.startsWith('minrelaytxfee=') && !l.startsWith('blockmintxfee=') && !l.startsWith('incrementalrelayfee='),
	)

	if (typeof settings['minrelaytxfee'] === 'number') {
		const btcPerKb = convertSatPerVbToBtcPerKb(settings['minrelaytxfee'])
		updatedLines.push(`minrelaytxfee=${btcPerKb}`)
	}

	if (typeof settings['blockmintxfee'] === 'number') {
		const btcPerKb = convertSatPerVbToBtcPerKb(settings['blockmintxfee'])
		updatedLines.push(`blockmintxfee=${btcPerKb}`)
	}

	if (typeof settings['incrementalrelayfee'] === 'number') {
		const btcPerKb = convertSatPerVbToBtcPerKb(settings['incrementalrelayfee'])
		updatedLines.push(`incrementalrelayfee=${btcPerKb}`)
	}

	return updatedLines
}

// HANDLERS FOR LINES WE ALWAYS ADD TO umbrel-bitcoin.conf

function appendRpcAuth(lines: string[]): string[] {
	const rpcUser = process.env['RPC_USER'] || 'umbrel'
	const rpcPass = process.env['RPC_PASS'] || 'moneyprintergobrrr'

	// Generate 16-byte random salt and convert to hex
	const salt = randomBytes(16).toString('hex')

	// Create HMAC-SHA256 with salt as key and password as message
	const hash = createHmac('sha256', salt).update(rpcPass).digest('hex')

	// Format as username:salt$hash
	const rpcAuthValue = `${rpcUser}:${salt}$${hash}`

	lines.push(`rpcauth=${rpcAuthValue}`)
	return lines
}

function appendRpcAllowIps(lines: string[]): string[] {
	if (process.env['APPS_SUBNET']) {
		lines.push(`rpcallowip=${process.env['APPS_SUBNET']}`)
	}
	lines.push('rpcallowip=127.0.0.1')
	return lines
}

function appendZmqPubs(lines: string[]): string[] {
	lines.push(`zmqpubrawblock=tcp://0.0.0.0:${process.env['ZMQ_RAWBLOCK_PORT'] || '28332'}`)
	lines.push(`zmqpubrawtx=tcp://0.0.0.0:${process.env['ZMQ_RAWTX_PORT'] || '28333'}`)
	lines.push(`zmqpubhashblock=tcp://0.0.0.0:${process.env['ZMQ_HASHBLOCK_PORT'] || '28334'}`)
	lines.push(`zmqpubsequence=tcp://0.0.0.0:${process.env['ZMQ_SEQUENCE_PORT'] || '28335'}`)
	lines.push(`zmqpubhashtx=tcp://0.0.0.0:${process.env['ZMQ_HASHTX_PORT'] || '28336'}`)
	return lines
}

// Append the "[chain]" network stanza with lines that must be present under a network stanza when not running on mainnet.
// port, bind, rpcport, rpcbind
function appendNetworkStanza(lines: string[], settings: SettingsSchema): string[] {
	const net = settings['chain'] ?? 'main'
	lines.push('') // blank spacer
	lines.push(`[${net}]`) // e.g. "[signet]", "[main]", etc

	// p2p and tor binds
	const p2pPort = process.env['P2P_PORT'] || '8333'
	const whitebindPort = process.env['P2P_WHITEBIND_PORT']
	lines.push(`port=${p2pPort}`)
	lines.push(`bind=0.0.0.0:${p2pPort}`)
	if (whitebindPort) {
		// Additional inbound P2P listener granting whitelisted permissions (whitebind). Intended for trusted internal apps; We do not publish externally.
		lines.push(`whitebind=0.0.0.0:${whitebindPort}`)
	}
	lines.push(`bind=${process.env['BITCOIND_IP']}:${process.env['TOR_PORT'] || '8334'}=onion`)

	// rpc binds
	lines.push(`rpcport=${process.env['RPC_PORT'] || '8332'}`)
	lines.push(`rpcbind=${process.env['BITCOIND_IP']}`)
	lines.push('rpcbind=127.0.0.1')

	return lines
}

function generateConfLines(settings: SettingsSchema): string[] {
	let lines = generateBaseConfLines(settings)

	// apply specific rules for certain settings that depend on other settings
	lines = handleTorProxy(lines, settings)
	lines = handleTor(lines, settings)
	lines = handleI2P(lines, settings)

	// apply unit conversions (we use different units in the UI and settings.json than what bitcoin.conf expects for certain settings)
	lines = handlePruneConversion(lines, settings)
	lines = handleFeeRateConversion(lines, settings)

	// append lines that we always want to be present
	lines = appendRpcAllowIps(lines)
	lines = appendZmqPubs(lines)
	lines = appendRpcAuth(lines)
	lines = appendNetworkStanza(lines, settings)

	return lines
}

// The contents of umbrel-bitcoin.conf for the given settings
function umbrelConfContents(settings: SettingsSchema): string {
	const lines = generateConfLines(settings)

	// Ensure a POSIX‐style trailing newline
	return lines.join('\n') + '\n'
}

// Write out umbrel-bitcoin.conf atomically
async function writeUmbrelConf(settings: SettingsSchema): Promise<void> {
	await writeWithBackup(UMBREL_BITCOIN_CONF, umbrelConfContents(settings))
}

// The current contents of bitcoin.conf, with our banner and its include line added if they are missing
async function bitcoinConfWithIncludeLine(): Promise<string> {
	await fse.ensureFile(BITCOIN_CONF)

	// A failed read is an error. Treating it as an empty file would overwrite the user's custom options with nothing.
	let contents = await fse.readFile(BITCOIN_CONF, 'utf8')

	// return early if the banner is already present
	if (!contents.startsWith(BITCOIN_CONF_BANNER)) {
		contents = `${BITCOIN_CONF_BANNER}\n${contents}`
	}

	// Ensure only one include line
	let seenInclude = false
	contents = contents
		.split(`\n`)
		.filter((line) => {
			if (line === BITCOIN_CONF_INCLUDE_LINE) {
				if (seenInclude) return false
				seenInclude = true
			}
			return true
		})
		.join('\n')

	return contents
}

async function ensureIncludeLine() {
	await writeWithBackup(BITCOIN_CONF, await bitcoinConfWithIncludeLine())
}

// Called at server startup (before launching bitcoind):
export async function ensureConfig(): Promise<SettingsSchema> {
	await fse.ensureDir(BITCOIN_DIR)

	// Migrate legacy app's bitcoin-config.json to this app's settings.json if it exists
	await migrateLegacyConfig()

	// Write out settings.json
	const settings = applyDerivedSettings(await loadAndValidateSettings())
	const contents = JSON.stringify(settings, null, 2) + '\n'
	await writeWithBackup(SETTINGS_JSON, contents)

	// Write umbrel-bitcoin.conf + ensure include line in bitcoin.conf
	await writeUmbrelConf(settings)
	await ensureIncludeLine()

	return settings
}

// METHODS CALLED BY API ROUTES

// Get current settings
export async function getSettings(): Promise<SettingsSchema> {
	if (!cachedSettings) cachedSettings = await loadAndValidateSettings()
	return cachedSettings
}

// Merge a settings patch into the current settings and validate the result. Throws a ZodError if it is invalid.
async function mergeAndValidateSettings(patch: Partial<SettingsSchema>): Promise<SettingsSchema> {
	const current = await getSettings()

	// Determine target version (payload wins, fallback to current, then latest)
	const selectedVersion = ((patch as {version?: SelectedVersion})?.version ??
		(current as {version?: SelectedVersion})?.version ??
		LATEST) as SelectedVersion
	const resolvedVersion = resolveVersion(selectedVersion)

	// Merge defaults for resolved version → current → patch, then validate via dynamic schema
	const mergedWithDefaults = {
		...(DefaultValuesForVersion(resolvedVersion) as Record<string, unknown>),
		...(current as Record<string, unknown>),
		...(patch as Record<string, unknown>),
	}
	const filtered = filterSettingsForVersion(mergedWithDefaults as Record<string, unknown>, selectedVersion)
	const validated = schemaForVersion(selectedVersion).parse(filtered) as SettingsSchema
	return applyDerivedSettings(validated)
}

const configUpdateSchema = z
	.object({
		// A patch for settings.json, validated against the settings schema of the selected Bitcoin Core version
		settings: z.record(z.unknown()).optional(),
		// The user's custom lines for bitcoin.conf. Any text: comments (#), blank lines, section headers, etc.
		customOptions: z.string().optional(),
	})
	.strict()

export type ConfigUpdate = {settings?: Partial<SettingsSchema>; customOptions?: string}
export type SavedConfig = {settings?: SettingsSchema; customOptions?: string}

// Save new settings and/or new custom options, then restart bitcoind once so the changes take effect.
// Whatever is left out of the update is left unchanged, and the return value has what was saved for each part given.
// Everything is validated before anything is written, and the files are written together (see writeAllWithBackup),
// so invalid settings or a failed write change nothing and do not restart bitcoind.
export async function updateConfig(update: ConfigUpdate): Promise<SavedConfig> {
	const {settings: patch, customOptions} = configUpdateSchema.parse(update)

	const settings = patch && (await mergeAndValidateSettings(patch as Partial<SettingsSchema>))
	// Normalise line endings and trim trailing whitespace
	const userLines = customOptions?.replace(/\r\n/g, '\n').trimEnd()

	// Nothing to save, so there is no need to restart bitcoind either
	if (!settings && userLines === undefined) return {}

	const files: {filePath: string; contents: string}[] = []

	// The new umbrel-bitcoin.conf, derived from the new settings
	if (settings) files.push({filePath: UMBREL_BITCOIN_CONF, contents: umbrelConfContents(settings)})

	if (userLines === undefined) {
		// Ensure bitcoin.conf has "includeconf=umbrel-bitcoin.conf"
		files.push({filePath: BITCOIN_CONF, contents: await bitcoinConfWithIncludeLine()})
	} else {
		// Overwrite bitcoin.conf with our banner + user-supplied lines
		const contents = userLines ? `${BITCOIN_CONF_BANNER}\n${userLines}\n` : `${BITCOIN_CONF_BANNER}\n`
		files.push({filePath: BITCOIN_CONF, contents})
	}

	// The new settings.json goes last. It is what we report as the saved settings and what umbrel-bitcoin.conf is
	// regenerated from at startup, so it only changes once the conf files have.
	if (settings) files.push({filePath: SETTINGS_JSON, contents: JSON.stringify(settings, null, 2) + '\n'})

	await writeAllWithBackup(files)

	// Update the in‐memory settings cache now that the files are written. If the restart below fails, this is still
	// what is saved and what bitcoind will use the next time it starts.
	if (settings) cachedSettings = settings

	// Restart bitcoind (once) so changes take effect
	try {
		await restart()
	} catch (error) {
		// The files are written, so this is not a failed save. The UI looks for the start of this message.
		const reason = error instanceof Error ? error.message : String(error)
		throw new Error(`Your changes were saved, but Bitcoin Core failed to restart: ${reason}`, {cause: error})
	}

	return {settings, customOptions: userLines}
}

// Update settings.json, umbrel-bitcoin.conf + bitcoin.conf, and restarts bitcoind
export async function updateSettings(patch: Partial<SettingsSchema>): Promise<SettingsSchema> {
	// A request without a body has always been treated as an empty patch
	const {settings} = await updateConfig({settings: patch ?? {}})
	return settings as SettingsSchema
}

// Restore defaults for the settings.json and umbrel-bitcoin.conf files.
// We do not touch any custom overrides the user has made to the bitcoin.conf file.
// Note: This preserves the current Bitcoin Core version if the user has pinned one (or falls back to LATEST) - it does NOT force a switch to the latest version.
export async function restoreDefaults(): Promise<SettingsSchema> {
	const current = await getSettings().catch(() => undefined)
	// Preserve the current version choice (or fall back to LATEST) - don't force upgrade to latest
	const selectedVersion = ((current as {version?: SelectedVersion} | undefined)?.version ?? LATEST) as SelectedVersion
	const resolvedVersion = resolveVersion(selectedVersion)
	const defaults = {
		...(DefaultValuesForVersion(resolvedVersion) as Record<string, unknown>),
		version: selectedVersion,
	} as SettingsSchema

	// If we're in dev, use the DEFAULT_CHAIN override if set (allows us to default to regtest)
	if (process.env['DEFAULT_CHAIN']) (defaults as Record<string, unknown>)['chain'] = process.env['DEFAULT_CHAIN']

	// Write settings.json
	const json = JSON.stringify(defaults, null, 2) + '\n'
	await writeWithBackup(SETTINGS_JSON, json)

	// Write umbrel-bitcoin.conf
	await writeUmbrelConf(defaults)

	// Ensure bitcoin.conf has "includeconf=umbrel-bitcoin.conf"
	await ensureIncludeLine()

	// Restart bitcoind so changes take effect
	await restart()

	// Update in‐memory settings cache if we were successful
	cachedSettings = defaults
	return defaults
}

// Get custom options from bitcoin.conf file
// Return only the lines after the banner lines that includeconf=umbrel-bitcoin.conf
export async function getCustomOptions(): Promise<string> {
	await fse.ensureFile(BITCOIN_CONF)

	const full = await fse.readFile(BITCOIN_CONF, 'utf8')

	// Slice off the banner text
	let extra = full.startsWith(BITCOIN_CONF_BANNER) ? full.slice(BITCOIN_CONF_BANNER.length) : full

	return extra.replace(/^\n/, '').trimEnd()
}

// Overwrite bitcoin.conf with our banner + user-supplied lines, and restarts bitcoind.
// Accepts any text: comments (#), blank lines, section headers, etc.
export async function updateCustomOptions(rawText: string): Promise<string> {
	const {customOptions} = await updateConfig({customOptions: rawText})
	return customOptions as string
}
