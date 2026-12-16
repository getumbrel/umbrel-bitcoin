import {useRef, useState, useEffect, useMemo} from 'react'
import * as THREE from 'three'
import {useFrame, useThree} from '@react-three/fiber'
import {RoundedBox, Text} from '@react-three/drei'
import {configureTextBuilder} from 'troika-three-text'
import prettyBytes from 'pretty-bytes'
import prettyMs from 'pretty-ms'

import {Transactions} from './Transactions'
import {createLiquidMaterial} from './liquidMaterial'
import {CHAIN_CONFIG, SPACING} from './chain.config'
import {easings} from './easings'

import type {Block} from '#types'
import type {MutableRefObject} from 'react'
import type {TrackState, ChainLayout, EnteringSubPhase} from './types'

// Configure troika-three-text for tight CSP compliance:
// We disable web workers to avoid having to loosen the CSP for blobs.
// Each Text component uses font="/roboto-regular.ttf" (locally hosted) instead
// of defaulting to reaching out to jsDelivr CDN for a font.
configureTextBuilder({
	useWorker: false,
})

const FACE_SIZE = CHAIN_CONFIG.CUBE_SIZE - CHAIN_CONFIG.BEVEL * 2 - CHAIN_CONFIG.FACE_GAP * 2

export interface BlockCubeProps {
	// Position on the chain: block height when synced, slot index while syncing.
	// The newest block sits at the left anchor; x is derived every frame as
	// (track.pos - chainX) * SPACING, so older blocks extend to the right.
	chainX: number
	isFlow: boolean
	label?: number // height label stamped on a flow cube when it spawned
	block?: Block
	loading?: boolean
	entering: boolean // run the spin-in/validate/flip choreography (new tip block)
	introIndex: number // >= 0: staggered appear when the synced chain first shows; -1: none
	track: MutableRefObject<TrackState>
	layout: MutableRefObject<ChainLayout>
	mouse: MutableRefObject<{x: number; y: number}>
	reducedMotion: boolean
}

export function BlockCube({
	chainX,
	isFlow,
	label,
	block,
	loading = false,
	entering,
	introIndex,
	track,
	layout,
	mouse,
	reducedMotion,
}: BlockCubeProps) {
	const groupRef = useRef<THREE.Group>(null!)
	const meshRef = useRef<THREE.Mesh>(null!)
	const facePlaneRef = useRef<THREE.Mesh>(null!)
	const frontContentGroupRef = useRef<THREE.Group>(null!)
	const [isHovered, setIsHovered] = useState(false)
	const liquidMaterial = useMemo(() => createLiquidMaterial(), [])

	const {clock} = useThree()

	// Animation values (mutated in the frame loop, never state)
	const mountTimeRef = useRef<number | null>(null)
	const yRef = useRef(0)
	const scaleRef = useRef(1)
	const opacityRef = useRef(1)
	const rotationRef = useRef({x: 0, y: 0, z: 0})
	const materialBlendRef = useRef(0)
	const loadingPlaneRef = useRef<THREE.Mesh>(null!)
	const loadingProgressRef = useRef(0)

	const [displaySubPhase, setDisplaySubPhase] = useState<EnteringSubPhase>(entering ? 'spinning-in' : 'complete')

	// Steady-state gates: skip per-frame material writes and the front-content
	// subtree traversal once values have settled (the common case — cubes only
	// animate during the entrance/intro)
	const appliedOpacityRef = useRef(-1)
	const materialTintedRef = useRef(false)

	const runsEntrance = entering && !reducedMotion
	const runsIntro = introIndex >= 0 && !runsEntrance && !reducedMotion

	// Dispose the hand-created liquid material when the cube scrolls out
	useEffect(() => () => liquidMaterial.dispose(), [liquidMaterial])

	useFrame((_, delta) => {
		if (!groupRef.current) return

		const now = clock.elapsedTime
		if (mountTimeRef.current === null) mountTimeRef.current = now
		const sinceMount = now - mountTimeRef.current

		const t = track.current
		const l = layout.current

		// --- Position along the chain (the one source of truth for motion) ---
		let x = l.xAnchor + (t.pos - chainX) * SPACING
		let targetY = 0
		let targetScale = isHovered && !t.dragging && !isFlow ? 1.05 : 1.0
		let targetOpacity = 1.0
		let entranceRotationY = 0

		// --- Entrance choreography for a new tip block ---
		// spin in showing the back face -> "Validating…" -> flash "Validated" -> flip to front
		let subPhase: EnteringSubPhase = 'complete'
		if (runsEntrance) {
			const spinInDuration = CHAIN_CONFIG.SPIN_IN_DURATION
			const validationStart = spinInDuration + CHAIN_CONFIG.VALIDATION_DELAY
			const verifiedStart = validationStart + CHAIN_CONFIG.VALIDATION_DURATION
			const spinToFrontStart = verifiedStart + CHAIN_CONFIG.VERIFIED_HOLD

			subPhase = 'spinning-in'
			if (sinceMount >= spinToFrontStart + CHAIN_CONFIG.SPIN_TO_FRONT_DURATION) {
				subPhase = 'complete'
			} else if (sinceMount >= spinToFrontStart) {
				subPhase = 'spinning-to-front'
			} else if (sinceMount >= verifiedStart) {
				subPhase = 'verified'
			} else if (sinceMount >= validationStart) {
				subPhase = 'validating'
			}

			// React bails out when the value is unchanged, so this only re-renders
			// on actual phase transitions
			if (displaySubPhase !== subPhase) setDisplaySubPhase(subPhase)

			switch (subPhase) {
				case 'spinning-in': {
					const progress = Math.min(sinceMount / spinInDuration, 1)
					const eased = easings.outExpo(progress)
					targetScale = eased
					entranceRotationY = Math.PI
					targetY += Math.sin(eased * Math.PI) * 0.5
					targetOpacity = eased
					x -= (1 - eased) * 0.5
					materialBlendRef.current = 1 - eased
					break
				}
				case 'validating':
					entranceRotationY = Math.PI
					materialBlendRef.current = 0
					break
				case 'verified':
					entranceRotationY = Math.PI
					materialBlendRef.current = 0.8
					break
				case 'spinning-to-front': {
					const progress = Math.min((sinceMount - spinToFrontStart) / CHAIN_CONFIG.SPIN_TO_FRONT_DURATION, 1)
					const eased = easings.outExpo(progress)
					entranceRotationY = Math.PI * (1 - eased)
					materialBlendRef.current = 0.8 * (1 - eased)
					break
				}
				case 'complete':
					entranceRotationY = 0
					materialBlendRef.current = 0
					break
			}
		}

		// --- Staggered intro when the synced chain first appears ---
		if (runsIntro) {
			const delay = introIndex * CHAIN_CONFIG.INTRO_STAGGER
			const progress = Math.min(Math.max((sinceMount - delay) / CHAIN_CONFIG.INTRO_DURATION, 0), 1)
			const eased = easings.outQuint(progress)
			targetScale *= 0.9 + 0.1 * eased
			targetOpacity *= eased
		}

		// --- Smooth transitions (x tracks exactly; the track itself is smooth) ---
		const lerpFactor = 1 - Math.pow(0.01, delta)
		yRef.current += (targetY - yRef.current) * lerpFactor
		scaleRef.current += (targetScale - scaleRef.current) * lerpFactor
		opacityRef.current += (targetOpacity - opacityRef.current) * lerpFactor
		// Snap opacity/scale during intro delay so cubes don't half-appear early
		if (runsIntro && sinceMount < introIndex * CHAIN_CONFIG.INTRO_STAGGER) {
			opacityRef.current = 0
			scaleRef.current = 0.9
		}

		// --- Mouse parallax ---
		const parallaxX = reducedMotion ? 0 : mouse.current.x * CHAIN_CONFIG.MAX_ROTATION
		const parallaxY = reducedMotion ? 0 : -mouse.current.y * CHAIN_CONFIG.MAX_ROTATION
		if (runsEntrance && subPhase !== 'complete') {
			// During the entrance flip, rotation must follow the choreography exactly
			rotationRef.current.y = entranceRotationY + parallaxX
			rotationRef.current.x = parallaxY
		} else {
			rotationRef.current.y += (parallaxX - rotationRef.current.y) * CHAIN_CONFIG.FOLLOW_SPEED
			rotationRef.current.x += (parallaxY - rotationRef.current.x) * CHAIN_CONFIG.FOLLOW_SPEED
		}

		// Train cars lean into the motion at speed (cars travel rightward).
		// Only while actually flowing — a train paused for browsing stands upright.
		const targetLean =
			isFlow && t.mode === 'flow' && !reducedMotion
				? -Math.min(t.speed * CHAIN_CONFIG.FLOW_LEAN_FACTOR, CHAIN_CONFIG.FLOW_LEAN_MAX)
				: 0
		rotationRef.current.z += (targetLean - rotationRef.current.z) * lerpFactor

		// --- Apply transforms ---
		groupRef.current.position.x = x
		groupRef.current.position.y = yRef.current
		groupRef.current.rotation.x = rotationRef.current.x
		groupRef.current.rotation.y = rotationRef.current.y
		groupRef.current.rotation.z = rotationRef.current.z
		groupRef.current.scale.setScalar(scaleRef.current)

		// --- Cube body material (incl. the green "validated" flash) ---
		// The JSX sets the defaults, so writes only happen while the entrance
		// choreography is tinting the material (plus one reset when it ends)
		if (meshRef.current) {
			const material = meshRef.current.material as THREE.MeshStandardMaterial

			if (runsEntrance && (subPhase === 'verified' || subPhase === 'spinning-to-front')) {
				const greenIntensity = materialBlendRef.current
				material.metalness = 0.8 + 0.15 * greenIntensity
				material.roughness = 0.5 - 0.4 * greenIntensity

				const baseGray = 0.8
				const greenTint = greenIntensity * 0.15
				material.color.setRGB(baseGray - greenTint * 0.2, baseGray + greenTint * 0.2, baseGray - greenTint * 0.1)

				material.emissive.setRGB(0, 0.1 * greenIntensity, 0.1 * greenIntensity * 0.267)
				material.emissiveIntensity = greenIntensity * 0.3
				materialTintedRef.current = true
			} else if (runsEntrance && materialBlendRef.current > 0) {
				// Entrance glow while spinning in
				material.metalness = 0.8 + 0.2 * materialBlendRef.current
				material.roughness = 0.5 - 0.3 * materialBlendRef.current
				material.color.set(0xcccccc)
				material.emissive.set(0xcccccc)
				material.emissiveIntensity = materialBlendRef.current * 0.1
				materialTintedRef.current = true
			} else if (materialTintedRef.current) {
				material.metalness = 0.8
				material.roughness = 0.5
				material.color.set(0xcccccc)
				material.emissive.set(0x000000)
				material.emissiveIntensity = 0
				materialTintedRef.current = false
			}
		}

		// Crossfade only the placeholder and the final grid texture. Labels
		// stay readable and the expensive grid render passes stay idle.
		const previous = loadingProgressRef.current
		const showingLoader = isFlow || loading
		const step = reducedMotion ? 1 : delta / (isFlow ? 0.3 : 0.18)
		const progress = showingLoader ? Math.min(previous + step, 1) : Math.max(previous - step, 0)
		loadingProgressRef.current = progress
		if (loadingPlaneRef.current) loadingPlaneRef.current.visible = progress > 0

		// Skip the traversal once the intro and the grid fade have settled.
		const revealingGrid = !showingLoader && progress !== previous
		if (revealingGrid || Math.abs(opacityRef.current - appliedOpacityRef.current) > 0.001) {
			appliedOpacityRef.current = opacityRef.current

			if (meshRef.current) {
				;(meshRef.current.material as THREE.MeshStandardMaterial).opacity = opacityRef.current
			}

			if (facePlaneRef.current) {
				;(facePlaneRef.current.material as THREE.MeshStandardMaterial).opacity = opacityRef.current * 0.8
			}

			if (frontContentGroupRef.current) {
				frontContentGroupRef.current.visible = opacityRef.current > 0.01
				frontContentGroupRef.current.traverse((child) => {
					if (child instanceof THREE.Mesh && child.material) {
						const material = child.material as THREE.Material & {uniforms?: {opacity?: {value: number}}}
						if (material.transparent !== undefined) {
							material.transparent = true
							material.opacity = opacityRef.current
						}
						if (material.uniforms?.opacity) {
							material.uniforms.opacity.value = opacityRef.current * (1 - progress)
						}
					}
				})
			}
		}

		// --- Liquid shader (validation effect / sync shimmer / placeholder shimmer) ---
		if (!reducedMotion) liquidMaterial.uniforms['uTime'].value = now

		if (runsEntrance && subPhase !== 'complete') {
			if (subPhase === 'spinning-in' || subPhase === 'validating') {
				liquidMaterial.uniforms['uOpacity'].value = Math.min(liquidMaterial.uniforms['uOpacity'].value + delta * 3, 0.8)
				liquidMaterial.uniforms['uColorProgress'].value = 0
			} else {
				// verified / spinning-to-front: turn green, then fade out during the flip
				liquidMaterial.uniforms['uColorProgress'].value = Math.min(
					liquidMaterial.uniforms['uColorProgress'].value + delta * 3,
					1.0,
				)
				if (subPhase === 'spinning-to-front') {
					liquidMaterial.uniforms['uOpacity'].value = Math.max(liquidMaterial.uniforms['uOpacity'].value - delta * 2, 0)
				}
			}
		} else if (progress > 0) {
			// Syncing train face, or a placeholder while history data loads
			const target = isFlow ? CHAIN_CONFIG.LOADING_LIQUID_OPACITY : CHAIN_CONFIG.PLACEHOLDER_LIQUID_OPACITY
			liquidMaterial.uniforms['uOpacity'].value = target * progress * opacityRef.current
			liquidMaterial.uniforms['uColorProgress'].value = 0
		} else {
			liquidMaterial.uniforms['uOpacity'].value = 0
			liquidMaterial.uniforms['uColorProgress'].value = 0
		}
	})

	const showBackFace = runsEntrance && displaySubPhase !== 'complete'
	const showFront = block !== undefined

	return (
		<group ref={groupRef} onPointerEnter={() => setIsHovered(true)} onPointerLeave={() => setIsHovered(false)}>
			{/* Cube body */}
			<RoundedBox
				ref={meshRef}
				args={[CHAIN_CONFIG.CUBE_SIZE, CHAIN_CONFIG.CUBE_SIZE, 1.5]}
				radius={CHAIN_CONFIG.BEVEL}
				smoothness={4}
			>
				<meshStandardMaterial color='#cccccc' metalness={0.8} roughness={0.5} transparent />
			</RoundedBox>

			{/* Front face: real block data */}
			{showFront && (
				<group ref={frontContentGroupRef}>
					<mesh ref={facePlaneRef} position={[0, 0, CHAIN_CONFIG.PLANE_Z]}>
						<planeGeometry args={[FACE_SIZE, FACE_SIZE]} />
						<meshStandardMaterial color='#000' transparent opacity={0.8} />
					</mesh>

					{block.transactionGrid.length > 0 && (
						<Transactions
							faceSize={FACE_SIZE}
							planeZ={CHAIN_CONFIG.PLANE_Z}
							isHovered={isHovered}
							animateIn={runsEntrance || runsIntro}
							block={block}
						/>
					)}

					<Text
						position={[-1.2, -0.8, CHAIN_CONFIG.PLANE_Z + 0.02]}
						fontSize={0.3}
						color='#ffffff'
						anchorX='left'
						anchorY='bottom'
						material-transparent={true}
						font='/roboto-regular.ttf'
					>
						{block.height.toLocaleString()}
					</Text>
					<Text
						position={[-1.2, -1.1, CHAIN_CONFIG.PLANE_Z + 0.02]}
						fontSize={0.2}
						color='#aaaaaa'
						anchorX='left'
						anchorY='bottom'
						material-transparent={true}
						font='/roboto-regular.ttf'
					>
						{typeof block.size === 'number' ? prettyBytes(block.size) : '—'} •{' '}
						{typeof block.time === 'number'
							? `${prettyMs(Math.max(Date.now() - block.time * 1000, 0), {compact: true, unitCount: 1})} ago`
							: '—'}
					</Text>
				</group>
			)}

			{/* Back face during the entrance flip: liquid + validation status */}
			{showBackFace && (
				<group rotation={[0, Math.PI, 0]}>
					<mesh position={[0, 0, CHAIN_CONFIG.PLANE_Z]}>
						<planeGeometry args={[FACE_SIZE, FACE_SIZE]} />
						<meshStandardMaterial color='#000' transparent opacity={0.8} />
					</mesh>

					<mesh position={[0, 0, CHAIN_CONFIG.PLANE_Z + 0.03]}>
						<planeGeometry args={[FACE_SIZE * 0.9, FACE_SIZE * 0.9]} />
						<primitive object={liquidMaterial} attach='material' />
					</mesh>

					<Text
						position={[-1.2, -0.8, CHAIN_CONFIG.PLANE_Z + 0.02]}
						fontSize={0.3}
						color={displaySubPhase === 'verified' || displaySubPhase === 'spinning-to-front' ? '#00ff00' : '#ffffff'}
						anchorX='left'
						anchorY='bottom'
						font='/roboto-regular.ttf'
					>
						{block?.height.toLocaleString() ?? '—'}
					</Text>
					<Text
						position={[1.2, 1.2, CHAIN_CONFIG.PLANE_Z + 0.02]}
						fontSize={0.2}
						color='#ffffff'
						anchorX='right'
						anchorY='top'
						font='/roboto-regular.ttf'
					>
						{displaySubPhase === 'verified' || displaySubPhase === 'spinning-to-front' ? 'Validated' : 'Validating...'}
					</Text>
					<Text
						position={[-1.2, -1.1, CHAIN_CONFIG.PLANE_Z + 0.02]}
						fontSize={0.2}
						color='#aaaaaa'
						anchorX='left'
						anchorY='bottom'
						font='/roboto-regular.ttf'
					>
						New Block
					</Text>
				</group>
			)}

			{/* Keep the same animation when labels arrive ahead of the grid. */}
			{!showBackFace && (
				<mesh ref={loadingPlaneRef} position={[0, 0, CHAIN_CONFIG.PLANE_Z + 0.015]}>
					<planeGeometry args={[FACE_SIZE * 0.9, FACE_SIZE * 0.9]} />
					<primitive object={liquidMaterial} attach='material' />
				</mesh>
			)}

			{!showFront && (
				<>
					<mesh position={[0, 0, CHAIN_CONFIG.PLANE_Z]}>
						<planeGeometry args={[FACE_SIZE, FACE_SIZE]} />
						<meshStandardMaterial color='#000' transparent opacity={0.8} />
					</mesh>

					{label !== undefined && (
						<>
							<Text
								position={[-1.2, -0.8, CHAIN_CONFIG.PLANE_Z + 0.02]}
								fontSize={0.3}
								color='#ffffff'
								anchorX='left'
								anchorY='bottom'
								font='/roboto-regular.ttf'
							>
								{label.toLocaleString()}
							</Text>
							<Text
								position={[-1.2, -1.1, CHAIN_CONFIG.PLANE_Z + 0.02]}
								fontSize={0.2}
								color='#aaaaaa'
								anchorX='left'
								anchorY='bottom'
								font='/roboto-regular.ttf'
							>
								Block
							</Text>
						</>
					)}
				</>
			)}
		</group>
	)
}
