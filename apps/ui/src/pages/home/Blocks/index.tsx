// The chain visualization: a continuous conveyor of blocks.
// While syncing it flows right-to-left like a train; once synced it follows
// the tip and becomes an infinitely-scrollable view of the whole chain.
import {useRef, useState} from 'react'
import {Canvas} from '@react-three/fiber'
import {motion, AnimatePresence} from 'framer-motion'

import {cn} from '@/lib/utils'
import {Chain} from './Chain'
import {CHAIN_CONFIG} from './chain.config'

import type {ChainUiState, ChainControls} from './types'

export default function Blocks() {
	const containerRef = useRef<HTMLDivElement>(null)
	const controls = useRef<ChainControls>({backToTip: () => {}})
	const [ui, setUi] = useState<ChainUiState>({canBrowse: false, awayFromTip: false, atTip: false})

	return (
		<div
			ref={containerRef}
			className={cn('relative w-full h-[180px] select-none', ui.canBrowse && 'cursor-grab active:cursor-grabbing')}
			// Vertical page scrolling passes through; horizontal drags scrub the chain
			style={{touchAction: 'pan-y'}}
		>
			<div className='absolute inset-0'>
				<Canvas orthographic camera={{position: [0, 0, 8], zoom: CHAIN_CONFIG.ZOOM}}>
					<Chain containerRef={containerRef} controls={controls} onUiState={setUi} />
				</Canvas>
			</div>

			{/* Edge fades so the chain reads as a continuous ribbon. Only above md
			    (768px) — below that the content container spans the whole screen and
			    blocks should just run off the physical edge. The left fade drops out
			    when the newest block is resting at the anchor: there's nothing beyond
			    that edge, so fading the latest block would just dim it. */}
			<div
				className={cn(
					'pointer-events-none absolute inset-y-0 left-0 w-10 z-10 hidden md:block bg-gradient-to-r from-black to-transparent transition-opacity duration-300',
					ui.atTip ? 'opacity-0' : 'opacity-100',
				)}
			/>
			<div className='pointer-events-none absolute inset-y-0 right-0 w-10 z-10 hidden md:block bg-gradient-to-l from-black to-transparent' />

			{/* Back to the tip after scrolling into history */}
			<AnimatePresence>
				{ui.awayFromTip && (
					<motion.button
						initial={{opacity: 0, y: 8, scale: 0.96}}
						animate={{opacity: 1, y: 0, scale: 1}}
						exit={{opacity: 0, y: 8, scale: 0.96}}
						transition={{duration: 0.2, ease: 'easeOut'}}
						onClick={() => controls.current.backToTip()}
						className='absolute left-3 bottom-3 z-10 rounded-full bg-white/10 backdrop-blur-md border border-white/15 px-3 py-1.5 text-[12px] font-[500] text-white/80 hover:bg-white/15 hover:text-white transition-colors cursor-pointer'
					>
						← Latest blocks
					</motion.button>
				)}
			</AnimatePresence>
		</div>
	)
}
