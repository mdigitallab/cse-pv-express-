let ffmpegInstance: any = null;

export async function compressAudioToMp3(
	file: File,
	onProgress?: (label: string) => void
): Promise<File> {
	// Si c'est déjà un petit MP3 (< 15 Mo), on ne perd pas de temps.
	const isMp3 = file.type === 'audio/mpeg' || file.name.toLowerCase().endsWith('.mp3');
	if (isMp3 && file.size < 15 * 1024 * 1024) {
		return file;
	}

	onProgress?.('Chargement du compresseur audio...');

	// Chargement direct depuis le navigateur (contourne totalement le bug Turbopack).
	const { FFmpeg } = await import(
		/* webpackIgnore: true */ 'https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js' as string
	);
	const { fetchFile, toBlobURL } = await import(
		/* webpackIgnore: true */ 'https://unpkg.com/@ffmpeg/util@0.12.1/dist/esm/index.js' as string
	);

if (!ffmpegInstance) {
    const ffmpeg = new FFmpeg();
    const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd';
    const ffmpegBaseURL = 'https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/esm';
    await ffmpeg.load({
      classWorkerURL: await toBlobURL(`${ffmpegBaseURL}/worker.js`, 'text/javascript'),
      coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
    });
    ffmpegInstance = ffmpeg;
  }

	const inputExt = file.name.split('.').pop() || 'audio';
	const inputName = `input.${inputExt}`;
	const outputName = 'output.mp3';

	onProgress?.(`Optimisation de ${file.name} (réduction de taille)...`);

	await ffmpegInstance.writeFile(inputName, await fetchFile(file));

	await ffmpegInstance.exec([
		'-i', inputName,
		'-vn',
		'-ac', '1',
		'-ar', '16000',
		'-b:a', '48k',
		outputName,
	]);

	const data = await ffmpegInstance.readFile(outputName);
	const blob = new Blob([data as unknown as BlobPart], { type: 'audio/mp3' });

	await ffmpegInstance.deleteFile(inputName);
	await ffmpegInstance.deleteFile(outputName);

	const newName = file.name.replace(/\.[^/.]+$/, '') + '_opt.mp3';
	return new File([blob], newName, { type: 'audio/mp3' });
}
