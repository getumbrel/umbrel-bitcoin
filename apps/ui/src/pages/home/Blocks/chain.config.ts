// Tunable constants for the chain visualization.
//
// The chain is a single conveyor: every cube's x position derives from
// `(chainX - track.pos) * SPACING`, so all motion — the syncing train, the
// slide when a new block arrives, user scrolling — is one continuous system.

export const CHAIN_CONFIG = {
	// Geometry (world units; camera zoom maps 1 world unit -> ZOOM px)
	CUBE_SIZE: 2.8,
	GAP: 0.15,
	BEVEL: 0.03,
	FACE_GAP: 0.01,
	PLANE_Z: 1.5 / 2 + 0.001,
	EDGE_MARGIN: 0.35, // gap between the anchored (newest) cube and the canvas edge
	ZOOM: 50,

	// Mouse parallax
	MAX_ROTATION: 0.15,
	FOLLOW_SPEED: 0.05,

	// Syncing train. An animated display height chases the node's real block
	// height (measured rate + closing the gap), and the train moves at that
	// same rate capped at FLOW_MAX_SPEED cars/sec — so below the cap every car
	// is exactly one block (consecutive numbers), and above it cars stride
	// automatically (real heights, spaced by whatever the node outpaced us by).
	FLOW_MAX_SPEED: 10, // cars/sec — the visual speed limit of the train
	FLOW_CATCHUP_RATE: 0.5, // 1/s — how fast the display height closes its lag behind the node
	FLOW_SPEED_SMOOTHING: 2.5, // 1/s — how fast the visual speed adapts
	FLOW_LEAN_FACTOR: 0.006, // rad per (car/s) — cubes lean into the motion at speed
	FLOW_LEAN_MAX: 0.05,
	FLOW_BROWSE_DEPTH: 2000, // cars — how far back a paused train can be browsed (labels beyond this are pruned)
	HEADER_FLOW_SPEED: 0.3, // constant drift while syncing headers (no block heights yet)
	PRE_HEADER_FLOW_SPEED: 0.15,

	// Tip following (synced): exponential approach — the slide-left on a new block
	TIP_SPRING_RATE: 4.5, // 1/s
	MAX_TIP_TRAVEL: 30, // "back to tip" from far away teleports to tip - this, then springs

	// Browsing physics
	MOMENTUM_DECAY: 2.2, // 1/s exponential decay of fling velocity
	MAX_FLING_VELOCITY: 120, // slots/sec
	FLING_HOLD_TIMEOUT: 0.1, // s — a pointer held still this long before release doesn't fling
	RUBBER_BAND: 0.25, // overshoot compression while dragging past an edge
	BOUND_SPRING_RATE: 9, // 1/s spring back inside bounds
	MIN_VELOCITY: 0.02, // slots/sec — momentum below this stops
	SNAP_TO_TIP_DISTANCE: 0.25, // this close to the tip we re-enter follow mode

	// History data paging (page size lives in lib/block-stream.ts — it's a data
	// contract shared with useBlockStream, not a visual tunable)
	FETCH_SETTLE_SECONDS: 0.15, // window must be stable this long before fetching
	MAX_FETCH_VELOCITY: 8, // don't fetch while flinging faster than this (slots/sec)

	// New-block entrance choreography (spin in showing "Validating…", flip to front)
	SPIN_IN_DURATION: 0.8,
	VALIDATION_DELAY: 0.2, // pause between the spin-in and "Validating…"
	VALIDATION_DURATION: 1.5,
	VERIFIED_HOLD: 0.3,
	SPIN_TO_FRONT_DURATION: 1.6,
	MAX_ENTRANCE_BURST: 3, // more new blocks at once than this -> skip the choreography

	// Loading/placeholder liquid
	LOADING_LIQUID_OPACITY: 0.6,
	PLACEHOLDER_LIQUID_OPACITY: 0.25,

	// Intro stagger when the synced chain first appears
	INTRO_STAGGER: 0.06,
	INTRO_DURATION: 0.45,
	INTRO_COUNT: 10, // how many cubes near the tip take part in the stagger
} as const

// Distance between adjacent block centers
export const SPACING = CHAIN_CONFIG.CUBE_SIZE + CHAIN_CONFIG.GAP

// Full length of the entrance choreography — anything that expires entrance
// bookkeeping derives from this, so tuning the phases above can't cut a
// running animation short
export const ENTRANCE_TOTAL_SECONDS =
	CHAIN_CONFIG.SPIN_IN_DURATION +
	CHAIN_CONFIG.VALIDATION_DELAY +
	CHAIN_CONFIG.VALIDATION_DURATION +
	CHAIN_CONFIG.VERIFIED_HOLD +
	CHAIN_CONFIG.SPIN_TO_FRONT_DURATION

// When the last staggered intro cube finishes
export const INTRO_TOTAL_SECONDS = CHAIN_CONFIG.INTRO_COUNT * CHAIN_CONFIG.INTRO_STAGGER + CHAIN_CONFIG.INTRO_DURATION
