import { NextRequest, NextResponse } from 'next/server';
import { GoogleGenAI } from '@google/genai';
import { createClient } from '@supabase/supabase-js';

export const maxDuration = 300;

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
const SINGLE_MODEL = 'gemini-3.8-flash';
const AUDIO_BUCKET = 'audios';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

interface AudioItem {
	url: string;
	name?: string;
	mimeType?: string;
	path?: string;
}

interface AttendeeItem {
	name: string;
	role?: string;
	group?: 'bureau_elus' | 'intervenants';
}

function guessMimeType(fileName?: string, url?: string, providedType?: string): string {
	if (providedType?.startsWith('audio/')) return providedType;
	const target = (fileName || url || '').toLowerCase();
	if (target.endsWith('.mp3')) return 'audio/mpeg';
	if (target.endsWith('.wav')) return 'audio/wav';
	if (target.endsWith('.m4a')) return 'audio/mp4';
	if (target.endsWith('.aac')) return 'audio/aac';
	if (target.endsWith('.ogg')) return 'audio/ogg';
	if (target.endsWith('.webm')) return 'audio/webm';
	return 'audio/mp4';
}

function isTrustedSupabaseStorageUrl(rawUrl: string): boolean {
	if (!supabaseUrl) return false;
	try {
		const target = new URL(rawUrl);
		const expectedBase = new URL(supabaseUrl);
		return (
			target.origin === expectedBase.origin &&
			target.pathname.includes(`/storage/v1/object/`) &&
			target.pathname.includes(`/${AUDIO_BUCKET}/`)
		);
	} catch {
		return false;
	}
}

function normalizeAudios(body: any): AudioItem[] {
	const rawItems =
		body?.fileUrls ??
		body?.audios ??
		body?.audioUrls ??
		body?.urls ??
		body?.files ??
		(body?.audioUrl ? [{ url: body.audioUrl }] : []);
	if (!Array.isArray(rawItems)) return [];

	return rawItems
		.map((entry: any): AudioItem | null => {
			if (typeof entry === 'string' && entry.trim()) return { url: entry.trim() };
			if (entry && typeof entry === 'object') {
				const url = entry.url || entry.publicUrl || entry.signedUrl || entry.fileUrl;
				if (typeof url === 'string' && url.trim()) {
					return {
						url: url.trim(),
						name: typeof entry.name === 'string' ? entry.name : undefined,
						mimeType: typeof entry.mimeType === 'string' ? entry.mimeType : undefined,
						path: typeof entry.path === 'string' ? entry.path.trim() : undefined,
					};
				}
			}
			return null;
		})
		.filter((item): item is AudioItem => item !== null);
}

function normalizeAttendees(body: any): AttendeeItem[] {
	if (!Array.isArray(body?.attendees)) return [];
	return body.attendees
		.map((item: any): AttendeeItem | null => {
			if (!item || typeof item !== 'object') return null;
			const name = typeof item.name === 'string' ? item.name.trim() : '';
			if (!name) return null;
			const role = typeof item.role === 'string' ? item.role.trim() : '';
			const group =
				item.group === 'bureau_elus' || item.group === 'intervenants'
					? item.group
					: undefined;
			return { name, role: role || undefined, group };
		})
		.filter((a: AttendeeItem | null): a is AttendeeItem => a !== null);
}

async function waitForGeminiFileActive(fileName: string, maxAttempts = 30): Promise<any> {
	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		const info = await ai.files.get({ name: fileName });
		const state = String((info as any)?.state || '').toUpperCase();
		if (!state || state === 'ACTIVE') return info;
		if (state === 'FAILED') {
			throw new Error(`Le traitement du fichier audio "${fileName}" a échoué côté Gemini.`);
		}
		await new Promise((resolve) => setTimeout(resolve, 1500));
	}
	throw new Error('Délai dépassé lors de la préparation du fichier audio sur Gemini.');
}

function cleanPvFormatting(text: string): string {
	return text
		.replace(/\*\*/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

export async function POST(req: NextRequest) {
	const uploadedGeminiFiles: string[] = [];
	const storagePathsToCleanup: string[] = [];

	try {
		if (!process.env.GEMINI_API_KEY) {
			return NextResponse.json(
				{ error: 'Clé GEMINI_API_KEY manquante sur le serveur.' },
				{ status: 500 }
			);
		}

		if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceRoleKey) {
			return NextResponse.json(
				{ error: 'Configuration Supabase incomplète sur le serveur.' },
				{ status: 500 }
			);
		}

		const authHeader = req.headers.get('authorization') || '';
		const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
		if (!token) {
			return NextResponse.json(
				{ error: 'Authentification requise pour générer un PV.' },
				{ status: 401 }
			);
		}

		const authClient = createClient(supabaseUrl, supabaseAnonKey);
		const {
			data: { user },
			error: authError,
		} = await authClient.auth.getUser(token);

		if (authError || !user) {
			return NextResponse.json(
				{ error: 'Session utilisateur invalide ou expirée.' },
				{ status: 401 }
			);
		}

		const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey);

		// Vérification du quota de l'utilisateur avant tout traitement
		let { data: quota } = await adminClient
			.from('user_quotas')
			.select('*')
			.eq('user_id', user.id)
			.single();

		if (!quota) {
			const { data: createdQuota } = await adminClient
				.from('user_quotas')
				.insert({
					user_id: user.id,
					email: user.email,
					plan: 'free_trial',
					minutes_remaining: 180,
					free_meetings_used: 0,
				})
				.select()
				.single();
			quota = createdQuota;
		}

		if (quota) {
			if (quota.plan === 'free_trial' && quota.free_meetings_used >= 1) {
				return NextResponse.json(
					{
						error: 'Votre 1re réunion offerte a déjà été utilisée. Souscrivez à un abonnement (Essentiel, Pro ou Grand CSE) ci-dessous pour continuer à générer vos PV.',
					},
					{ status: 403 }
				);
			}
			if (quota.minutes_remaining <= 0) {
				return NextResponse.json(
					{
						error: 'Votre crédit d’heures d’audio est épuisé. Choisissez un abonnement ou une recharge +4h ci-dessous pour continuer.',
					},
					{ status: 403 }
				);
			}
		}

		const body = await req.json();
		const meetingTitle =
			typeof body?.meetingTitle === 'string' && body.meetingTitle.trim()
				? body.meetingTitle.trim()
				: typeof body?.title === 'string' && body.title.trim()
					? body.title.trim()
					: 'Réunion du CSE';
		const meetingDate =
			typeof body?.meetingDate === 'string'
				? body.meetingDate
				: typeof body?.date === 'string'
					? body.date
					: '';

		const audios = normalizeAudios(body);
		if (!audios.length) {
			return NextResponse.json(
				{ error: 'Aucun fichier audio fourni.' },
				{ status: 400 }
			);
		}

		for (const item of audios) {
			if (!isTrustedSupabaseStorageUrl(item.url)) {
				return NextResponse.json(
					{ error: 'URL audio refusée : la source doit provenir du stockage sécurisé M Lab Vox.' },
					{ status: 400 }
				);
			}
			if (item.path) {
				if (!item.path.startsWith(`${user.id}/`) || item.path.includes('..')) {
					return NextResponse.json(
						{ error: 'Chemin de fichier audio non autorisé.' },
						{ status: 403 }
					);
				}
				storagePathsToCleanup.push(item.path);
			}
		}

		const attendees = normalizeAttendees(body);
		const modelToUse =
			typeof body?.model === 'string' && body.model.trim()
				? body.model.replace(/^models\//, '').trim()
				: SINGLE_MODEL;

		const attendeesSection =
			attendees.length > 0
				? `Personnes présentes / intervenants cochés pour cette séance (respecte strictement ces noms et fonctions) :
${attendees.map((a: AttendeeItem) => `- ${a.name}${a.role ? ` — ${a.role}` : ''}`).join('\n')}`
				: `Aucune liste de présents n'a été cochée : mentionne uniquement les noms et fonctions explicitement audibles dans l'audio sans en inventer.`;

		const fileParts: any[] = [];
		let totalEstimatedMinutes = 0;

		for (let i = 0; i < audios.length; i++) {
			const item = audios[i];
			const partLabel = item.name || `Partie ${i + 1} sur ${audios.length}`;

			const audioResponse = await fetch(item.url);
			if (!audioResponse.ok) {
				return NextResponse.json(
					{
						error: `Impossible de récupérer l'audio "${partLabel}" depuis le stockage (HTTP ${audioResponse.status}).`,
					},
					{ status: 400 }
				);
			}

			const arrayBuffer = await audioResponse.arrayBuffer();
			// Estimation prudente de la durée (~1 Mo/min pour MP3/M4A standard, minimum 1 min)
			const fileSizeMb = arrayBuffer.byteLength / (1024 * 1024);
			totalEstimatedMinutes += Math.max(1, Math.round(fileSizeMb));

			const mimeType = guessMimeType(
				item.name,
				item.url,
				item.mimeType || audioResponse.headers.get('content-type') || undefined
			);

			const uploadedFile = await ai.files.upload({
				file: new Blob([arrayBuffer], { type: mimeType }),
				config: { mimeType, displayName: `part-${i + 1}-${item.name || 'audio'}` },
			});

			let readyFile = uploadedFile;
			if (uploadedFile?.name) {
				uploadedGeminiFiles.push(uploadedFile.name);
				readyFile = await waitForGeminiFileActive(uploadedFile.name);
			}

			fileParts.push({
				fileData: {
					fileUri: readyFile?.uri || uploadedFile.uri,
					mimeType: readyFile?.mimeType || uploadedFile.mimeType || mimeType,
				},
			});
		}

		// Vérifier que l'audio ne dépasse pas le plafond de 180 min (3 h) pour l'offre d'essai
		if (quota && quota.plan === 'free_trial' && totalEstimatedMinutes > 195) {
			return NextResponse.json(
				{
					error: 'La durée de votre enregistrement dépasse la limite de 3 heures de la 1re réunion offerte. Souscrivez à un abonnement ci-dessous pour traiter cette séance.',
				},
				{ status: 403 }
			);
		}

		const prompt = `Tu es un rédacteur professionnel spécialisé dans les procès-verbaux de réunions de Comité Social et Économique (CSE) en droit français.
À partir de l'ensemble des enregistrements audio fournis pour cette séance, rédige un Procès-Verbal COMPLET, APPROFONDI, STRUCTURÉ, FIDÈLE et IRRÉPROCHABLE SUR LE PLAN LINGUISTIQUE en français.

Séance : ${meetingTitle} | Date : ${meetingDate || 'Non précisée'}.

${attendeesSection}

Exigences de fond et de volume :
- Le PV doit refléter la richesse et la durée réelle des échanges : développe chaque point et chaque sous-point avec précision, sans résumer à l'extrême.
- Rédige des paragraphes complets et détaillés pour chaque intervention importante, question posée, réponse apportée, argument de la Direction et analyse des élus ou experts.
- Conserve l'intégralité des faits, chiffres, montants, ratios, dates, décisions prises, votes (pour / contre / abstention / unanimité ou avis rendu) et engagements (qui s'engage, sur quoi, et avec quelle échéance si précisée).

Correction linguistique et orthographique :
- Corrige systématiquement toutes les fautes d'orthographe, de grammaire, d'accord, de conjugaison, d'accents et de ponctuation, ainsi que les maladresses orales ou coquilles de transcription.
- Soigne la capitalisation (majuscules en début de phrase, sur les noms propres et fonctions/titres selon l'usage) tout en respectant l'orthographe exacte des noms et prénoms des personnes cochées dans la liste ci-dessus.
- Veille à ce qu'aucune phrase ne soit coupée ni laissée inachevée.

Règles strictes :
- N'invente aucun fait, chiffre, vote, nom ou propos absent des enregistrements fournis.
- Si l'identité d'un intervenant est incertaine malgré la liste, indique [identité à confirmer].
- Signale les passages incompréhensibles par [passage inaudible].
- Garde un ton formel, neutre et institutionnel.
- N'utilise pas d'astérisques doubles (**).

Structure attendue :
1. En-tête de la séance et liste des participants / intervenants présents (avec leur fonction exacte lorsqu'elle est connue)
2. Déroulement et points abordés (développés de manière approfondie point par point et sous-point par sous-point, avec les échanges et questions/réponses)
3. Décisions, votes et engagements (en distinguant nettement les engagements de la Direction, ceux des élus du CSE et ceux des éventuels intervenants/experts)
4. Clôture de la séance (heure de fin si mentionnée et conclusion de séance)`;

		const response = await ai.models.generateContent({
			model: modelToUse,
			contents: [...fileParts, prompt],
			config: {
				maxOutputTokens: 32768,
				temperature: 0.2,
			},
		});

		const rawPv = response?.text?.trim();
		if (!rawPv) {
			return NextResponse.json(
				{ error: 'Le modèle a renvoyé une réponse vide lors de la génération du PV.' },
				{ status: 502 }
			);
		}

		// Mise à jour du quota après génération réussie
		if (quota) {
			const isFreeTrial = quota.plan === 'free_trial';
			const updatedMinutes = isFreeTrial
				? 0
				: Math.max(0, quota.minutes_remaining - totalEstimatedMinutes);
			const updatedFreeMeetings = isFreeTrial
				? quota.free_meetings_used + 1
				: quota.free_meetings_used;

			await adminClient
				.from('user_quotas')
				.update({
					minutes_remaining: updatedMinutes,
					free_meetings_used: updatedFreeMeetings,
					updated_at: new Date().toISOString(),
				})
				.eq('user_id', user.id);
		}

		const pvText = cleanPvFormatting(rawPv);
		return NextResponse.json({ pv: pvText, modelUsed: modelToUse });
	} catch (error: any) {
		const rawMessage = String(error?.message || '');
		const statusCode =
			Number(error?.status || error?.code) ||
			(rawMessage.includes('429') ? 429 : rawMessage.includes('503') ? 503 : 500);
		const message =
			statusCode === 429
				? 'Quota journalier Gemini atteint (429 RESOURCE_EXHAUSTED). Réessaie plus tard.'
				: statusCode === 503
					? 'Le modèle Gemini est temporairement surchargé (503 UNAVAILABLE). Réessaie dans un instant.'
					: error?.message || 'Erreur interne lors de la génération du PV.';
// Enregistrement automatique de l'erreur dans Supabase
    try {
      const { createClient } = await import('@supabase/supabase-js');
      const supabaseAdmin = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.SUPABASE_SERVICE_ROLE_KEY!
      );

      await supabaseAdmin.from('app_errors').insert({
        user_email: 'inconnu',
        error_message: `[${statusCode}] ${message}`,
      });
    } catch (logErr) {
      console.error('Impossible de logger dans app_errors:', logErr);
    }
		return NextResponse.json(
			{ error: message, code: statusCode },
			{ status: statusCode >= 400 && statusCode < 600 ? statusCode : 500 }
		);
	} finally {
		for (const fileName of uploadedGeminiFiles) {
			try {
				await ai.files.delete({ name: fileName });
			} catch {
				// Ignore cleanup errors so they do not mask the main response.
			}
		}
		if (supabaseUrl && supabaseServiceRoleKey && storagePathsToCleanup.length > 0) {
			try {
				const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey);
				await adminClient.storage.from(AUDIO_BUCKET).remove(storagePathsToCleanup);
			} catch {
				// Ignore cleanup errors so they do not mask the main response.
			}
		}
	}
}