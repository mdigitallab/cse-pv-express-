export async function compressAudioToMp3(
	file: File,
	onProgress?: (label: string) => void
): Promise<File> {
	// Envoi direct vers Supabase Storage (limite déjà portée à 500 Mo)
	return file;
}
