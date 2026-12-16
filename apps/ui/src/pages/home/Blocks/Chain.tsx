import {useState, useRef, useEffect, useMemo} from 'react'
import {useThree, useFrame} from '@react-three/fiber'
import {useReducedMotion} from 'framer-motion'

import {useSyncStatus} from '@/hooks/useSyncStatus'
import {useBlocks} from '@/hooks/useBlocks'
import {syncStage} from '@/lib/sync-progress'

import {BlockCube} from './BlockCube'
import {useGlobalMouseRef} from './useGlobalMouse'
import {useSyncRate} from './useSyncRate'
import {useBlockGrids, useBlockWindow} from './useBlockWindow'
import {useChainDrag} from './useChainDrag'
import {CHAIN_CONFIG, SPACING, ENTRANCE_TOTAL_SECONDS, INTRO_TOTAL_SECONDS} from './chain.config'

import type {RefObject, MutableRefObject} from 'react'
import type {TrackState, ChainLayout, ChainBounds, ChainUiState, ChainControls} from './types'

interface ChainProps {
	containerRef: RefObject<HTMLDivElement | null>
	controls: MutableRefObject<ChainControls>
	onUiState: (ui: ChainUiState) => void
}

const TIP_BLOCKS = 5

type VisibleWindow = {kind: 'flow' | 'blocks'; start: number; end: number}

// The chain orchestrator. Owns the track (one float: which chain coordinate
// sits at the right anchor), advances it every frame according to the current
// mode, and windows the visible cubes so only ~8 are ever mounted:
//
//   flow    — syncing: the track advances continuously (the train); newly
//             synced cars enter at the left edge stamped with the
//             currently-synced height and drift right into history
//   tip     — synced, at the tip: track springs toward tipHeight, so each new
//             block couples on at the left and nudges the chain right
//   browse  — synced, user scrolling: drag/wheel + momentum within
//             [genesis/prune, tip], with history data paged in on demand
export function Chain({containerRef, controls, onUiState}: ChainProps) {
	const {clock, viewport} = useThree()
	const reducedMotion = useReducedMotion() ?? false
	const mouse = useGlobalMouseRef()

	// --- Data ---
	const {data: syncStatus} = useSyncStatus()
	const stage = syncStage(syncStatus)
	const synced = stage === 'synced'
	const {data: tipBlocks = [], isFetching: fetchingTip} = useBlocks({limit: TIP_BLOCKS, stage})
	const rateRef = useSyncRate(syncStatus)

	// The WebSocket delivers new blocks instantly while the sync poll can be
	// ~2s stale, so tipBlocks may legitimately run a block or two ahead of the
	// polled height. Anything further ahead is stale cache — an orphaned block
	// after a reorg, or another chain's blocks right after a network switch —
	// so the poll wins there (and this lets the tip height decrease again).
	const polledHeight = syncStatus?.blockHeight ?? 0
	const wsHeight = tipBlocks.length > 0 ? tipBlocks[tipBlocks.length - 1].height : 0
	const tipHeight = wsHeight > polledHeight && wsHeight <= polledHeight + 5 ? wsHeight : polledHeight
	const minHeight = Math.max(0, syncStatus?.pruneHeight ?? 0)

	// --- Shared mutable state (frame loop + input handlers, zero re-renders) ---
	const track = useRef<TrackState>({
		pos: 0,
		vel: 0,
		mode: 'flow',
		dragging: false,
		speed: CHAIN_CONFIG.PRE_HEADER_FLOW_SPEED,
	})
	const layout = useRef<ChainLayout>({
		halfWidth: 0,
		xAnchor: 0,
		pxPerSlot: SPACING * CHAIN_CONFIG.ZOOM,
	})
	// Bounds are recomputed every frame (they track the train's head while
	// syncing); the frame loop owns them.
	const bounds = useRef<ChainBounds>({min: 0, max: 0, enabled: false, resumeMode: 'tip'})

	// Keep the layout ref current (assigning to refs during render is fine)
	layout.current.halfWidth = viewport.width / 2
	layout.current.xAnchor = -viewport.width / 2 + CHAIN_CONFIG.CUBE_SIZE / 2 + CHAIN_CONFIG.EDGE_MARGIN

	// Latest values for the frame loop
	const stageRef = useRef(stage)
	stageRef.current = stage
	const syncRef = useRef(syncStatus)
	syncRef.current = syncStatus
	const tipRef = useRef(tipHeight)
	tipRef.current = tipHeight
	const minHeightRef = useRef(minHeight)
	minHeightRef.current = minHeight

	// --- Windowing state (only re-renders on integer window changes) ---
	const [visibleWindow, setVisibleWindow] = useState<VisibleWindow>({kind: 'flow', start: 0, end: -1})
	const windowRef = useRef(visibleWindow)
	windowRef.current = visibleWindow
	const lastWindowChangeRef = useRef(0)
	const [fetchWindow, setFetchWindow] = useState({start: 0, end: -1, gridStart: 0, gridEnd: -1})
	const fetchWindowRef = useRef(fetchWindow)
	fetchWindowRef.current = fetchWindow

	// Train cars: label stamped when a slot first enters from the left.
	// displayHeight is the animated height the train "is at" — it chases the
	// node's real height, and cars are stamped from it as they spawn, so at low
	// sync rates every car is exactly one block and at high rates cars stride.
	// lead is the train's head position — track.pos equals it while flowing, and
	// freezes when the user grabs the train mid-sync to browse passed cars.
	// minSpawned is the oldest car that ever existed (the browse floor).
	const flowStateRef = useRef<{
		lastSpawned: number
		lastLabelHeight: number
		displayHeight: number
		lead: number
		minSpawned: number
		lastStepTime: number // reduced motion: when the train last stepped a whole car
		labels: Map<number, number | undefined>
	}>({
		lastSpawned: -Infinity,
		lastLabelHeight: -1,
		displayHeight: -1,
		lead: 0,
		minSpawned: 0,
		lastStepTime: 0,
		labels: new Map(),
	})

	// Heights currently running the new-block entrance choreography
	const [enteringHeights, setEnteringHeights] = useState<ReadonlySet<number>>(() => new Set())
	const prevTipRef = useRef(0)

	// Staggered intro when the synced chain first appears
	const [intro, setIntro] = useState<{end: number} | null>(null)

	const uiRef = useRef<ChainUiState>({canBrowse: false, awayFromTip: false, atTip: false})

	useChainDrag({containerRef, track, layout, bounds})

	// --- Mode transitions ---
	// Syncing -> synced: snap the track to the tip and play the intro stagger.
	// Synced -> syncing (e.g. network switch): back to the train.
	useEffect(() => {
		const t = track.current
		// "Flow world" includes browsing the paused train mid-sync
		const inFlowWorld = t.mode === 'flow' || windowRef.current.kind === 'flow'
		if (synced && syncStatus) {
			if (inFlowWorld) {
				// Cancel any active drag — the coordinate space is about to switch
				// from train slots to block heights under the pointer
				t.dragging = false
				t.mode = 'tip'
				t.pos = tipHeight
				t.vel = 0
				setIntro({end: tipHeight})
			}
		} else if (!synced) {
			if (!inFlowWorld) {
				t.dragging = false
				t.mode = 'flow'
				t.pos = 0
				t.vel = 0
				flowStateRef.current = {
					lastSpawned: -Infinity,
					lastLabelHeight: -1,
					displayHeight: -1,
					lead: 0,
					minSpawned: 0,
					lastStepTime: 0,
					labels: new Map(),
				}
			}
		}
	}, [synced, syncStatus, tipHeight])

	// End the intro shortly after it starts. Managed separately from the mode
	// transition above: that effect re-runs on every sync poll, which would
	// cancel a timer it owned before it ever fired.
	useEffect(() => {
		if (!intro) return
		const timer = setTimeout(() => setIntro(null), INTRO_TOTAL_SECONDS * 1000)
		return () => clearTimeout(timer)
	}, [intro])

	// --- New tip blocks: run the entrance choreography when following the tip ---
	useEffect(() => {
		const prevTip = prevTipRef.current
		prevTipRef.current = tipHeight
		if (!synced || prevTip === 0 || tipHeight <= prevTip) return
		if (track.current.mode !== 'tip') return // browsing: chain stays put, no theater
		if (tipHeight - prevTip > CHAIN_CONFIG.MAX_ENTRANCE_BURST) return // burst catch-up: just slide

		setEnteringHeights((prev) => {
			const next = new Set(prev)
			for (let h = prevTip + 1; h <= tipHeight; h++) next.add(h)
			return next
		})
	}, [tipHeight, synced])

	// Drop entrance bookkeeping for cubes that scrolled out to the left, so a
	// remounting cube doesn't replay the choreography. Heights above the window
	// must be kept — a just-added tip height is only picked up by the window on
	// the next frame.
	useEffect(() => {
		if (enteringHeights.size === 0) return
		const next = new Set<number>()
		for (const h of enteringHeights) {
			if (h >= visibleWindow.start) next.add(h)
		}
		if (next.size !== enteringHeights.size) setEnteringHeights(next)
	}, [visibleWindow, enteringHeights])

	// Expire entrance bookkeeping once the choreography is over (covers the
	// scroll-away-and-back case without risking a replay on remount). The extra
	// couple of seconds is grace so a cube that mounted late never gets its
	// flip cut short.
	useEffect(() => {
		if (enteringHeights.size === 0) return
		const timer = setTimeout(() => setEnteringHeights(new Set()), (ENTRANCE_TOTAL_SECONDS + 2) * 1000)
		return () => clearTimeout(timer)
	}, [enteringHeights])

	// --- Controls exposed to the DOM overlay ---
	useEffect(() => {
		controls.current.backToTip = () => {
			const t = track.current
			const b = bounds.current
			// Synced: spring to the tip. Syncing: spring to the train's head and
			// resume the flow animation.
			t.mode = b.resumeMode
			t.vel = 0
			// From far away, teleport most of the distance and spring the rest
			if (b.max - t.pos > CHAIN_CONFIG.MAX_TIP_TRAVEL) t.pos = b.max - CHAIN_CONFIG.MAX_TIP_TRAVEL
		}
	}, [controls, bounds])

	// --- History data for the visible window (settle-gated) ---
	const {pageMap, pageFailed} = useBlockWindow({
		start: fetchWindow.start,
		end: fetchWindow.end,
		minHeight,
		tipHeight,
		enabled: synced && fetchWindow.end >= fetchWindow.start,
	})

	const blocksByHeight = useMemo(() => {
		const map = new Map(pageMap)
		// Tip blocks (REST + live WebSocket) carry the full transactionGrid — they win
		for (const block of tipBlocks) map.set(block.height, block)
		return map
	}, [pageMap, tipBlocks])

	// Keep grids on overlapping cubes during a scroll, but start no new reads
	// until the view settles. The latest five already come with full data.
	const settled = synced && visibleWindow.start === fetchWindow.start && visibleWindow.end === fetchWindow.end
	const {blocksWithGrids, loadingGrids} = useBlockGrids({
		blocks: blocksByHeight,
		start: Math.max(visibleWindow.start, fetchWindow.gridStart, minHeight),
		end: Math.min(visibleWindow.end, fetchWindow.gridEnd, fetchingTip ? tipHeight - TIP_BLOCKS : tipHeight),
		enabled: settled,
	})

	// --- Frame loop: advance the track, maintain the window ---
	useFrame((_, rawDelta) => {
		const delta = Math.min(rawDelta, 0.1) // clamp tab-switch time jumps
		const now = clock.elapsedTime
		const t = track.current
		const l = layout.current
		const b = bounds.current
		const st = stageRef.current
		const flow = flowStateRef.current
		const isSynced = st === 'synced'

		// During IBD, the display height tracks the node's real height. The poll
		// is up to 2s stale, so between polls we extrapolate at the measured rate
		// (a signed gap term pulls us back toward truth on each poll) instead of
		// sprinting to the stale target and stalling — a stall would starve the
		// cars of numbers. validatedHeaderHeight is a hard ceiling: the node can
		// never have synced past its headers. This runs in every mode so that a
		// train paused for browsing still resumes at the node's actual height.
		let chaseVel = 0
		if (st === 'IBD') {
			const target = syncRef.current?.blockHeight ?? 0
			const headerCeil = (syncRef.current?.validatedHeaderHeight ?? 0) || Infinity
			if (flow.displayHeight < 0) flow.displayHeight = target
			const gap = target - flow.displayHeight
			chaseVel = Math.max(0, Math.max(0, rateRef.current) + gap * CHAIN_CONFIG.FLOW_CATCHUP_RATE)
			flow.displayHeight = Math.min(flow.displayHeight + chaseVel * delta, headerCeil)
		}

		// Browsing bounds: the real chain when synced; the already-passed train
		// cars while syncing (their head freezes while the user is browsing)
		const slotsAcross = (l.halfWidth * 2 - CHAIN_CONFIG.CUBE_SIZE - 2 * CHAIN_CONFIG.EDGE_MARGIN) / SPACING
		if (isSynced) {
			b.max = tipRef.current
			b.min = Math.min(tipRef.current, minHeightRef.current + slotsAcross)
			b.enabled = tipRef.current > 0
			b.resumeMode = 'tip'
		} else {
			b.max = flow.lead
			b.min = Math.min(flow.lead, flow.minSpawned + slotsAcross)
			b.enabled = flow.lastSpawned !== -Infinity && flow.lastSpawned - flow.minSpawned > 3
			b.resumeMode = 'flow'
		}

		// Advance the track
		if (t.mode === 'flow') {
			if (t.pos < flow.lead - 0.01) {
				// Returning from a mid-sync browse: spring forward to the train's
				// head, then resume flowing
				if (reducedMotion) {
					t.pos = flow.lead
				} else {
					t.pos += (flow.lead - t.pos) * (1 - Math.exp(-CHAIN_CONFIG.TIP_SPRING_RATE * delta))
					if (flow.lead - t.pos < 0.01) t.pos = flow.lead
				}
			} else if (reducedMotion) {
				// No conveyor motion, but keep the information: step a whole car
				// (a jump cut, not a slide) whenever the display height has moved
				// past the last stamped label, at most FLOW_MAX_SPEED steps/sec
				t.speed = 0
				if (
					st === 'IBD' &&
					flow.displayHeight >= 0 &&
					Math.floor(flow.displayHeight) > flow.lastLabelHeight &&
					now - flow.lastStepTime >= 1 / CHAIN_CONFIG.FLOW_MAX_SPEED
				) {
					flow.lead += 1
					flow.lastStepTime = now
				}
				t.pos = flow.lead
			} else {
				let targetSpeed: number
				if (st === 'pre-headers') {
					targetSpeed = CHAIN_CONFIG.PRE_HEADER_FLOW_SPEED
				} else if (st === 'headers') {
					targetSpeed = CHAIN_CONFIG.HEADER_FLOW_SPEED
				} else {
					// The train runs at the sync rate, capped for readability: below
					// the cap every car is one real block; above it cars stride
					targetSpeed = Math.min(chaseVel, CHAIN_CONFIG.FLOW_MAX_SPEED)
				}
				t.speed += (targetSpeed - t.speed) * Math.min(CHAIN_CONFIG.FLOW_SPEED_SMOOTHING * delta, 1)
				flow.lead += t.speed * delta
				t.pos = flow.lead
			}
		} else if (t.mode === 'tip') {
			const target = tipRef.current
			if (reducedMotion) {
				t.pos = target
			} else {
				t.pos += (target - t.pos) * (1 - Math.exp(-CHAIN_CONFIG.TIP_SPRING_RATE * delta))
				if (Math.abs(target - t.pos) < 0.001) t.pos = target
			}
		} else if (!t.dragging) {
			// browse: momentum + spring back inside bounds
			t.pos += t.vel * delta
			t.vel *= Math.exp(-CHAIN_CONFIG.MOMENTUM_DECAY * delta)

			if (t.pos > b.max) {
				t.pos = b.max + (t.pos - b.max) * Math.exp(-CHAIN_CONFIG.BOUND_SPRING_RATE * delta)
				t.vel *= Math.exp(-10 * delta)
				if (t.pos - b.max < 0.01 && Math.abs(t.vel) < CHAIN_CONFIG.MIN_VELOCITY) {
					t.pos = b.max
					t.vel = 0
					t.mode = b.resumeMode
				}
			} else if (t.pos < b.min) {
				t.pos = b.min - (b.min - t.pos) * Math.exp(-CHAIN_CONFIG.BOUND_SPRING_RATE * delta)
				t.vel *= Math.exp(-10 * delta)
				if (b.min - t.pos < 0.01 && Math.abs(t.vel) < CHAIN_CONFIG.MIN_VELOCITY) {
					t.pos = b.min
					t.vel = 0
				}
			} else if (Math.abs(t.vel) < CHAIN_CONFIG.MIN_VELOCITY) {
				t.vel = 0
				if (b.max - t.pos < CHAIN_CONFIG.SNAP_TO_TIP_DISTANCE) t.mode = b.resumeMode
			}
		}

		// Visible window (one cube of buffer beyond each edge).
		// Newest (highest) at the left edge, oldest visible at the right edge.
		const buffer = CHAIN_CONFIG.CUBE_SIZE
		let start = Math.ceil(t.pos - (l.halfWidth + buffer - l.xAnchor) / SPACING)
		let end = Math.floor(t.pos + (l.halfWidth + buffer + l.xAnchor) / SPACING)
		let kind: VisibleWindow['kind']

		if (!isSynced || t.mode === 'flow') {
			kind = 'flow'
			if (t.mode === 'flow') {
				// Stamp heights on cars entering from the left (the newest side)
				const isIBD = st === 'IBD'
				const stampLabel = (): number | undefined => {
					if (!isIBD || flow.displayHeight < 0) return undefined
					const height = Math.floor(flow.displayHeight)
					// Spawns can momentarily outpace a slowing node — never repeat a number
					if (height <= flow.lastLabelHeight) return undefined
					flow.lastLabelHeight = height
					return height
				}
				if (flow.lastSpawned === -Infinity) {
					// Initial batch appears all at once: number the cars consecutively
					// downward from the current height — the blocks right behind it
					flow.lastSpawned = end
					flow.minSpawned = start
					const lead = stampLabel()
					if (lead !== undefined) {
						for (let slot = end, h = lead; slot >= start && h >= 0; slot--, h--) {
							flow.labels.set(slot, h)
						}
					}
				} else if (end > flow.lastSpawned) {
					for (let slot = flow.lastSpawned + 1; slot <= end; slot++) {
						flow.labels.set(slot, stampLabel())
					}
					flow.lastSpawned = end
				}
				// Keep only a bounded history of passed cars — an unpruned labels
				// Map would grow for the entire IBD (days at 10 cars/sec)
				const browseFloor = flow.lastSpawned - CHAIN_CONFIG.FLOW_BROWSE_DEPTH
				if (flow.minSpawned < browseFloor) {
					for (let slot = flow.minSpawned; slot < browseFloor; slot++) flow.labels.delete(slot)
					flow.minSpawned = browseFloor
				}
			} else {
				// Browsing the paused train: don't render past its frozen head —
				// cars beyond it don't exist yet
				end = Math.min(end, flow.lastSpawned)
			}
			// Labels are kept for the whole flow session (a Map of ints — tiny)
			// so users can browse back through everything that has passed
			if (flow.lastSpawned !== -Infinity) start = Math.max(start, flow.minSpawned)
		} else {
			kind = 'blocks'
			start = Math.max(start, minHeightRef.current)
			end = Math.min(end, tipRef.current)
		}

		const w = windowRef.current
		if (w.kind !== kind || w.start !== start || w.end !== end) {
			lastWindowChangeRef.current = now
			setVisibleWindow({kind, start, end})
		}

		// Fetch window: wait for the view to settle so a hard fling doesn't
		// hammer the node with history pages it will scroll straight past
		if (kind === 'blocks' && end >= start) {
			const notFlinging = t.dragging || Math.abs(t.vel) < CHAIN_CONFIG.MAX_FETCH_VELOCITY
			const settled = now - lastWindowChangeRef.current > CHAIN_CONFIG.FETCH_SETTLE_SECONDS
			const fw = fetchWindowRef.current
			if (notFlinging && settled) {
				// Exclude the mount buffer and the slivers under the edge fades.
				// A block qualifies when its centre is in the viewport.
				// During the spring back to the tip, use its final position.
				const pos = t.mode === 'tip' ? b.max : t.pos
				const gridStart = Math.ceil(pos - (l.halfWidth - l.xAnchor) / SPACING)
				const gridEnd = Math.floor(pos + (l.halfWidth + l.xAnchor) / SPACING)
				if (fw.start !== start || fw.end !== end || fw.gridStart !== gridStart || fw.gridEnd !== gridEnd) {
					setFetchWindow({start, end, gridStart, gridEnd})
				}
			}
		}

		// DOM overlay state (Back-to-tip pill, grab cursor, edge fades).
		// awayFromTip also covers browsing the paused train mid-sync (b.max is
		// the train's head there). The left fade only drops at the synced tip —
		// while syncing, cars enter through that edge and the fade belongs.
		const awayFromTip = b.enabled && b.max - t.pos > 1.5
		const atTip = isSynced && b.enabled && tipRef.current - t.pos < 0.05
		if (
			awayFromTip !== uiRef.current.awayFromTip ||
			b.enabled !== uiRef.current.canBrowse ||
			atTip !== uiRef.current.atTip
		) {
			uiRef.current = {canBrowse: b.enabled, awayFromTip, atTip}
			onUiState(uiRef.current)
		}
	})

	// Dev-only introspection for driving/debugging the chain from the console
	if (import.meta.env.DEV && typeof window !== 'undefined') {
		;(window as unknown as {__chain?: unknown}).__chain = {
			track: track.current,
			window: visibleWindow,
			entering: [...enteringHeights],
			tipHeight,
			synced,
			stage,
			blocksLoaded: blocksByHeight.size,
			hasBlock: (height: number) => blocksByHeight.has(height),
			flow: {
				displayHeight: flowStateRef.current.displayHeight,
				lastLabelHeight: flowStateRef.current.lastLabelHeight,
				lastSpawned: flowStateRef.current.lastSpawned,
				lead: flowStateRef.current.lead,
				minSpawned: flowStateRef.current.minSpawned,
				labels: [...flowStateRef.current.labels.entries()],
			},
		}
	}

	// --- Render the visible cubes ---
	const cubes = []
	if (visibleWindow.end >= visibleWindow.start) {
		for (let i = visibleWindow.start; i <= visibleWindow.end; i++) {
			if (visibleWindow.kind === 'flow') {
				cubes.push(
					<BlockCube
						key={`flow-${i}`}
						chainX={i}
						isFlow
						label={flowStateRef.current.labels.get(i)}
						entering={false}
						introIndex={-1}
						track={track}
						layout={layout}
						mouse={mouse}
						reducedMotion={reducedMotion}
					/>,
				)
			} else {
				const block = blocksWithGrids.get(i)
				// A prefetched page can supply labels before we even request the grid.
				const waitingForTip = fetchingTip && i > tipHeight - TIP_BLOCKS
				const loading =
					!block?.transactionGrid.length &&
					(!settled || waitingForTip || (block ? loadingGrids.has(i) : !pageFailed(i)))
				cubes.push(
					<BlockCube
						key={i}
						chainX={i}
						isFlow={false}
						block={block}
						loading={loading}
						entering={enteringHeights.has(i)}
						// Stagger only the handful of cubes near the tip during the intro
						introIndex={intro && intro.end - i >= 0 && intro.end - i <= CHAIN_CONFIG.INTRO_COUNT ? intro.end - i : -1}
						track={track}
						layout={layout}
						mouse={mouse}
						reducedMotion={reducedMotion}
					/>,
				)
			}
		}
	}

	return (
		<>
			<ambientLight intensity={0.8} />
			<directionalLight position={[5, 8, 3]} intensity={1.5} />
			{cubes}
		</>
	)
}
