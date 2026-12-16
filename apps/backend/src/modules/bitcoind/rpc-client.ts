const url = `http://${process.env['BITCOIND_IP'] || '127.0.0.1'}:${process.env['RPC_PORT'] || '8332'}/`
const auth = `Basic ${Buffer.from(
	`${process.env['RPC_USER'] || 'umbrel'}:${process.env['RPC_PASS'] || 'moneyprintergobrrr'}`,
).toString('base64')}`

let nextId = 0

async function post(method: string, body: unknown): Promise<unknown> {
	const res = await fetch(url, {
		method: 'POST',
		headers: {'Content-Type': 'application/json', Authorization: auth},
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(30_000),
	})

	// Auth failures return non-JSON (text/html 401). Consume body to free connection.
	if (!res.ok && !res.headers.get('content-type')?.includes('application/json')) {
		const text = await res.text()
		throw new Error(`RPC ${method}: HTTP ${res.status} ${text}`.trim())
	}

	// V1_LEGACY: RPC errors return non-200 but still have a JSON body, so we
	// intentionally don't gate on res.ok here — just parse and check error.
	try {
		return await res.json()
	} catch {
		throw new Error(`RPC ${method}: invalid JSON response (HTTP ${res.status})`)
	}
}

export const rpcClient = {
	async command<T = unknown>(method: string, ...params: unknown[]): Promise<T> {
		const json = (await post(method, {method, params, id: nextId++})) as {
			result: T
			error: {code: number; message: string} | null
		}

		if (json.error) {
			throw new Error(`RPC ${method}: ${json.error.message} (code ${json.error.code})`)
		}

		return json.result
	},

	// JSON-RPC batch: many commands in one HTTP round trip. Rejects if any
	// command failed, mirroring command()'s error contract. Results are
	// returned in call order (bitcoind may respond out of order).
	async batch<T = unknown>(calls: Array<[method: string, ...params: unknown[]]>): Promise<T[]> {
		if (calls.length === 0) return []

		const label = `batch(${calls[0][0]} x${calls.length})`
		const requests = calls.map(([method, ...params]) => ({method, params, id: nextId++}))
		const json = (await post(label, requests)) as
			| Array<{id: number; result: T; error: {code: number; message: string} | null}>
			| {error?: {code: number; message: string} | null}

		// A request-level failure comes back as a single error object, not an array
		if (!Array.isArray(json)) {
			const error = json?.error
			throw new Error(
				`RPC ${label}: ${error ? `${error.message} (code ${error.code})` : 'unexpected non-array response'}`,
			)
		}

		const byId = new Map(json.map((response) => [response.id, response]))
		return requests.map((request) => {
			const response = byId.get(request.id)
			if (!response) throw new Error(`RPC ${request.method}: missing batch response`)
			if (response.error) {
				throw new Error(`RPC ${request.method}: ${response.error.message} (code ${response.error.code})`)
			}
			return response.result
		})
	},
}
