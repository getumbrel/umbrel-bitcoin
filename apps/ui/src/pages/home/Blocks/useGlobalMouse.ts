import {useRef, useEffect} from 'react'

// Global mouse position as a ref (normalized -1..1).
// Ref-based on purpose: the cubes read it inside useFrame every frame, and
// state-based tracking would re-render the whole chain on every mousemove.
export function useGlobalMouseRef() {
	const mouse = useRef({x: 0, y: 0})

	useEffect(() => {
		const handleMouseMove = (event: MouseEvent) => {
			if (
				event.clientX >= 0 &&
				event.clientX <= window.innerWidth &&
				event.clientY >= 0 &&
				event.clientY <= window.innerHeight
			) {
				mouse.current.x = (event.clientX / window.innerWidth) * 2 - 1
				mouse.current.y = -(event.clientY / window.innerHeight) * 2 + 1
			} else {
				mouse.current.x = 0
				mouse.current.y = 0
			}
		}

		const handleMouseLeave = () => {
			mouse.current.x = 0
			mouse.current.y = 0
		}

		document.addEventListener('mousemove', handleMouseMove)
		document.addEventListener('mouseleave', handleMouseLeave)

		return () => {
			document.removeEventListener('mousemove', handleMouseMove)
			document.removeEventListener('mouseleave', handleMouseLeave)
		}
	}, [])

	return mouse
}
