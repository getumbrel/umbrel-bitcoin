import {useEffect} from 'react'

import {CHAIN_CONFIG} from './chain.config'

import type {RefObject, MutableRefObject} from 'react'
import type {TrackState, ChainLayout, ChainBounds} from './types'

// Pointer-drag + horizontal-wheel scrolling for the chain.
//
// Writes directly to the shared TrackState ref — never React state — so
// scrubbing through the chain costs zero re-renders. Momentum and the
// spring-back inside bounds run in Chain's frame loop; this hook only turns
// input events into position/velocity.
export function useChainDrag({
	containerRef,
	track,
	layout,
	bounds,
}: {
	containerRef: RefObject<HTMLDivElement | null>
	track: MutableRefObject<TrackState>
	layout: MutableRefObject<ChainLayout>
	bounds: MutableRefObject<ChainBounds>
}) {
	useEffect(() => {
		const el = containerRef.current
		if (!el) return

		let active = false
		let pointerId = -1
		let lastX = 0
		let lastT = 0
		let vel = 0 // slots/sec, EMA over recent moves
		let dragRaw = 0 // un-rubber-banded drag position

		// iOS-style resistance when dragging past an edge
		const rubber = (raw: number) => {
			const {min, max} = bounds.current
			if (raw > max) return max + (raw - max) * CHAIN_CONFIG.RUBBER_BAND
			if (raw < min) return min - (min - raw) * CHAIN_CONFIG.RUBBER_BAND
			return raw
		}

		const onPointerDown = (event: PointerEvent) => {
			if (!bounds.current.enabled) return
			if (event.pointerType === 'mouse' && event.button !== 0) return
			// Don't hijack clicks on overlay controls (e.g. the back-to-tip pill) —
			// pointer capture would otherwise swallow their click events
			if (event.target instanceof Element && event.target.closest('button')) return

			active = true
			pointerId = event.pointerId
			el.setPointerCapture(event.pointerId)
			lastX = event.clientX
			lastT = performance.now()
			vel = 0

			const t = track.current
			t.dragging = true
			t.mode = 'browse'
			t.vel = 0
			dragRaw = t.pos
		}

		const onPointerMove = (event: PointerEvent) => {
			if (!active || event.pointerId !== pointerId) return

			const t = track.current
			// Chain cancelled the drag (e.g. sync completed and the world changed
			// under the finger) — ignore the rest of this gesture
			if (!t.dragging) return

			const now = performance.now()
			const dx = event.clientX - lastX
			const dt = Math.max((now - lastT) / 1000, 1e-4)
			lastX = event.clientX
			lastT = now

			// Content follows the finger. Newest block sits at the left, history to
			// the right — dragging left pulls older blocks into view -> pos decreases
			const dSlots = dx / layout.current.pxPerSlot
			dragRaw += dSlots
			t.pos = rubber(dragRaw)

			vel = vel * 0.8 + (dSlots / dt) * 0.2
		}

		const endDrag = (event: PointerEvent) => {
			if (!active || event.pointerId !== pointerId) return
			active = false

			const t = track.current
			if (!t.dragging) return // drag was cancelled mid-gesture
			t.dragging = false
			// The velocity EMA only updates on pointermove, so a pointer held
			// still before release would fling with its stale pre-pause speed
			const heldStill = performance.now() - lastT > CHAIN_CONFIG.FLING_HOLD_TIMEOUT * 1000
			t.vel = heldStill ? 0 : Math.max(-CHAIN_CONFIG.MAX_FLING_VELOCITY, Math.min(CHAIN_CONFIG.MAX_FLING_VELOCITY, vel))
		}

		const onWheel = (event: WheelEvent) => {
			if (!bounds.current.enabled) return
			// Only consume clearly-horizontal gestures; vertical page scroll passes through
			if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return
			event.preventDefault()

			const {min, max} = bounds.current
			const t = track.current
			if (t.dragging) return

			t.mode = 'browse'
			t.vel = 0
			// Hard clamp (no rubber band) — wheel deltas are discrete, a spring would
			// fight them. Scrolling right moves toward older blocks -> pos decreases.
			t.pos = Math.max(min, Math.min(max, t.pos - event.deltaX / layout.current.pxPerSlot))
			if (max - t.pos < CHAIN_CONFIG.SNAP_TO_TIP_DISTANCE) t.mode = bounds.current.resumeMode
		}

		el.addEventListener('pointerdown', onPointerDown)
		el.addEventListener('pointermove', onPointerMove)
		el.addEventListener('pointerup', endDrag)
		el.addEventListener('pointercancel', endDrag)
		el.addEventListener('wheel', onWheel, {passive: false})

		return () => {
			el.removeEventListener('pointerdown', onPointerDown)
			el.removeEventListener('pointermove', onPointerMove)
			el.removeEventListener('pointerup', endDrag)
			el.removeEventListener('pointercancel', endDrag)
			el.removeEventListener('wheel', onWheel)
		}
	}, [containerRef, track, layout, bounds])
}
