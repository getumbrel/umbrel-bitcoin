import {Textarea} from '@/components/ui/textarea'

// The text lives in the settings page, which saves it with the "Save changes" button like every other setting
// `onRetry` is given when the saved overrides could not be loaded
export default function CustomConfigEditor({
	value,
	onChange,
	disabled,
	onRetry,
}: {
	value: string
	onChange: (value: string) => void
	disabled: boolean
	onRetry?: () => void
}) {
	return (
		<div className='border border-white/20 rounded-lg p-4 w-full'>
			<label className='text-[14px] font-[400] text-white'>Custom bitcoin.conf overrides</label>
			<p className='text-[13px] font-[400] text-white/60'>
				Add custom bitcoin.conf options here. Any options here will override settings from the other tabs.
			</p>

			{onRetry && (
				<p className='mt-2 text-xs text-red-500'>
					Could not load your saved overrides.{' '}
					<button type='button' className='underline cursor-pointer' onClick={() => onRetry()}>
						Retry
					</button>
				</p>
			)}

			<Textarea
				className='mt-2 h-40 w-full whitespace-pre-wrap !text-[13px] text-white border border-white/20 rounded-lg p-2 resize-none
					[&::-webkit-scrollbar]:w-[3px] [&::-webkit-scrollbar]:bg-transparent
					[&::-webkit-scrollbar-thumb]:bg-[hsla(0,0%,100%,0.15)] [&::-webkit-scrollbar-thumb]:rounded-full
					[&::-webkit-scrollbar-thumb]:hover:bg-[hsla(0,0%,100%,0.25)]
					[&::-webkit-scrollbar-track]:bg-transparent
					[scrollbar-width:thin] [scrollbar-color:hsla(0,0%,100%,0.15)_transparent]
					focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:border-white/30'
				placeholder='# Add comments, [sections], or key=value lines here…'
				value={value}
				onChange={(e) => onChange(e.target.value)}
				disabled={disabled}
			/>
		</div>
	)
}
