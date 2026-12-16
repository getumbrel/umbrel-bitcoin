import fse from 'fs-extra'

// If `filePath` exists, copy it to `filePath.bak`, overwriting any existing backup. Returns whether there was a file to back up.
async function backupFile(filePath: string): Promise<boolean> {
	const exists = await fse.pathExists(filePath)
	if (!exists) return false
	const backupPath = `${filePath}.bak`
	await fse.copy(filePath, backupPath, {overwrite: true})
	return true
}

// Write several files together, so that a failed write does not leave some of them changed and the rest unchanged.
// Every file is first backed up and written in full to a tmp file next to it. If any of that fails (disk full,
// permissions, ...) then no file has changed. Only then are the tmp files renamed into place, in the order given. Each
// rename is atomic, needs no more disk space, and is not expected to fail. If one does fail anyway, the files that were
// already renamed are put back from their backups (best effort), so that the files still match each other.
export async function writeAllWithBackup(files: {filePath: string; contents: string}[]): Promise<void> {
	const timestamp = Date.now()
	// TODO: consider adding a counter to avoid collisions
	const staged = files.map((file) => ({...file, tmpPath: `${file.filePath}.${timestamp}.tmp`, hasBackup: false}))
	const renamed: typeof staged = []

	try {
		for (const file of staged) {
			file.hasBackup = await backupFile(file.filePath)
			await fse.writeFile(file.tmpPath, file.contents, 'utf8')
		}
		for (const file of staged) {
			await fse.rename(file.tmpPath, file.filePath)
			renamed.push(file)
		}
	} catch (error) {
		// Put back the files that were already renamed, by renaming their backups into place (atomic, and needs no more
		// disk space either). A file that did not exist before is removed again.
		for (const {filePath, hasBackup} of renamed) {
			const restore = hasBackup ? fse.rename(`${filePath}.bak`, filePath) : fse.remove(filePath)
			await restore.catch(() => {})
		}
		// Don't leave tmp files behind
		await Promise.all(staged.map(({tmpPath}) => fse.remove(tmpPath).catch(() => {})))
		throw error
	}
}

export async function writeWithBackup(filePath: string, contents: string) {
	await writeAllWithBackup([{filePath, contents}])
}
