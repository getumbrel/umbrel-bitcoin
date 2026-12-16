// The chain has three modes, all driven by one number: `track.pos`, the
// chain coordinate (block height, or slot index while syncing) that sits at
// the left-side anchor. The newest block is leftmost; history extends to
// the right.
//
//   flow    — node is syncing; pos advances continuously (the train)
//   tip     — synced and following the tip; pos springs toward tipHeight
//   browse  — user is scrolling through history; pos follows drag/momentum
export type ChainMode = 'flow' | 'tip' | 'browse'

// Mutable per-frame state shared between Chain and the cubes via a ref.
// Everything here is written inside pointer handlers / useFrame — never
// React state — so scrolling and the train never re-render the tree.
export interface TrackState {
	pos: number
	vel: number // slots/sec (browse momentum)
	mode: ChainMode
	dragging: boolean // false-while-pointer-down means the drag was cancelled
	speed: number // current flow speed (smoothed, cubes/sec)
}

export interface ChainLayout {
	halfWidth: number // world units
	xAnchor: number // x of the cube whose chainX === track.pos (near the left edge)
	pxPerSlot: number // CSS px of drag per one block of scroll
}

export interface ChainBounds {
	min: number // lowest allowed track.pos (oldest block/car at the right edge)
	max: number // tip height when synced; the train's head while syncing
	enabled: boolean // browsing allowed
	resumeMode: 'tip' | 'flow' // mode to re-enter when the user returns to the newest edge
}

export type EnteringSubPhase = 'spinning-in' | 'validating' | 'verified' | 'spinning-to-front' | 'complete'

export interface ChainUiState {
	canBrowse: boolean
	awayFromTip: boolean // far enough back to show the back-to-tip pill
	atTip: boolean // newest block resting at the left anchor — nothing beyond the left edge
}

export interface ChainControls {
	backToTip: () => void
}
