 'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { createClient, Session } from '@supabase/supabase-js';
import { Document, Packer, Paragraph, TextRun, HeadingLevel } from 'docx';
import { saveAs } from 'file-saver';
import ParticipantsSelector, { SelectedAttendee } from './ParticipantsSelector';

const supabase = createClient(
	process.env.NEXT_PUBLIC_SUPABASE_URL!,
	process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// 👉 COLLE ICI TES 4 LIENS DE PAIEMENT STRIPE (https://buy.stripe.com/...)
const STRIPE_LINKS = {
	essentiel: 'https://buy.stripe.com/REMPLACER_PAR_LIEN_ESSENTIEL_49',
	pro: 'https://buy.stripe.com/REMPLACER_PAR_LIEN_PRO_89',
	grandCse: 'https://buy.stripe.com/REMPLACER_PAR_LIEN_GRAND_CSE_149',
	recharge4h: 'https://buy.stripe.com/REMPLACER_PAR_LIEN_RECHARGE_29',
};

export default function Home() {
	const [session, setSession] = useState<Session | null>(null);
	const [authLoading, setAuthLoading] = useState(true);
	const [email, setEmail] = useState('');
	const [password, setPassword] = useState('');
	const [authError, setAuthError] = useState('');
	const [signingIn, setSigningIn] = useState(false);

	const [title, setTitle] = useState('Réunion Ordinaire du CSE');
	const [date, setDate] = useState('');
	const [files, setFiles] = useState<File[]>([]);
	const [selectedAttendees, setSelectedAttendees] = useState<SelectedAttendee[]>([]);
	const [loading, setLoading] = useState(false);
	const [pvResult, setPvResult] = useState('');
	const [error, setError] = useState('');
	const [hasConsented, setHasConsented] = useState(false);

	useEffect(() => {
		setDate(new Date().toISOString().split('T')[0]);

		supabase.auth.getSession().then(({ data: { session: currentSession } }) => {
			setSession(currentSession);
			setAuthLoading(false);
		});

		const {
			data: { subscription },
		} = supabase.auth.onAuthStateChange((_event, updatedSession) => {
			setSession(updatedSession);
		});

		return () => subscription.unsubscribe();
	}, []);

	const handleLogin = async (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		setSigningIn(true);
		setAuthError('');

		const { error: signInError } = await supabase.auth.signInWithPassword({
			email: email.trim(),
			password,
		});

		if (signInError) {
			setAuthError('Identifiants invalides ou compte non activé. Vérifiez votre e-mail et votre mot de passe.');
		}
		setSigningIn(false);
	};

	const handleLogout = async () => {
		await supabase.auth.signOut();
		setPvResult('');
		setFiles([]);
		setError('');
	};

	const handleGenerate = async (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		if (files.length === 0) {
			setError('Veuillez sélectionner au moins un fichier audio.');
			return;
		}
		if (!hasConsented) {
			setError('Veuillez cocher la case attestant de l’information des participants avant de générer le PV.');
			return;
		}

		setLoading(true);
		setError('');
		setPvResult('');
		const uploadedPaths: string[] = [];

		try {
			const {
				data: { session: activeSession },
				error: sessionError,
			} = await supabase.auth.getSession();

			if (sessionError || !activeSession?.access_token) {
				throw new Error('Session expirée ou non authentifiée. Veuillez vous reconnecter.');
			}

			const fileUrls: { url: string; mimeType: string; name: string; path: string }[] = [];

			for (const file of files) {
				const cleanName = `${activeSession.user.id}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
				const { error: uploadError } = await supabase.storage
					.from('audios')
					.upload(cleanName, file);

				if (uploadError) {
					throw new Error(`Erreur envoi audio vers le stockage : ${uploadError.message}`);
				}
				uploadedPaths.push(cleanName);

				const { data: signedData, error: signedError } = await supabase.storage
					.from('audios')
					.createSignedUrl(cleanName, 3600);

				if (signedError || !signedData?.signedUrl) {
					throw new Error(`Impossible de générer le lien sécurisé pour "${file.name}".`);
				}

				fileUrls.push({
					url: signedData.signedUrl,
					mimeType: file.type || 'audio/mp4',
					name: file.name,
					path: cleanName,
				});
			}

			const res = await fetch('/api/generate-pv', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${activeSession.access_token}`,
				},
				body: JSON.stringify({
					title,
					date,
					fileUrls,
					attendees: selectedAttendees,
				}),
			});

			const rawText = await res.text();
			let data: any = {};
			try {
				data = JSON.parse(rawText);
			} catch {
				throw new Error(`Réponse serveur inattendue : ${rawText.slice(0, 120)}`);
			}

			if (!res.ok) throw new Error(data.error || 'Erreur lors de la génération');
			setPvResult(data.pv || '');
		} catch (err: any) {
			setError(err.message || 'Une erreur est survenue.');
		} finally {
			if (uploadedPaths.length > 0) {
				await supabase.storage.from('audios').remove(uploadedPaths);
			}
			setLoading(false);
		}
	};

	const handleDownloadWord = async () => {
		if (!pvResult) return;

		const lines = pvResult.split('\n');
		const children: Paragraph[] = [
			new Paragraph({
				text: `PROCÈS-VERBAL - ${title.toUpperCase()}`,
				heading: HeadingLevel.HEADING_1,
			}),
			new Paragraph({
				text: `Date de la séance : ${date}`,
				spacing: { after: 300 },
			}),
		];

		lines.forEach((line) => {
			const cleanLine = line.replace(/\*\*/g, '').trim();
			if (!cleanLine) {
				children.push(new Paragraph({ text: '' }));
			} else if (line.startsWith('### ')) {
				children.push(new Paragraph({
					text: cleanLine.replace(/^###\s*/, ''),
					heading: HeadingLevel.HEADING_3,
					spacing: { before: 200, after: 100 },
				}));
			} else if (line.startsWith('## ') || line.startsWith('# ')) {
				children.push(new Paragraph({
					text: cleanLine.replace(/^#+\s*/, ''),
					heading: HeadingLevel.HEADING_2,
					spacing: { before: 240, after: 120 },
				}));
			} else {
				children.push(new Paragraph({
					children: [new TextRun(cleanLine)],
					spacing: { after: 100 },
				}));
			}
		});

		const doc = new Document({ sections: [{ children }] });
		const blob = await Packer.toBlob(doc);
		saveAs(blob, `M_Labvox_PV_CSE_${date}.docx`);
	};

	const renderFooter = () => (
		<footer className="max-w-5xl mx-auto mt-12 pt-6 border-t border-slate-800/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
			<p>© {new Date().getFullYear()} M Digital Lab — Michel Bénard (SIRET 10774374200010)</p>
			<div className="flex flex-wrap items-center gap-4">
				<Link href="/mentions-legales" className="hover:text-blue-400 transition">
					Mentions légales
				</Link>
				<Link href="/confidentialite-cgv" className="hover:text-blue-400 transition">
					Confidentialité (RGPD) &amp; CGV / CGU
				</Link>
			</div>
		</footer>
	);

	if (authLoading) {
		return (
			<main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 text-slate-100 flex items-center justify-center p-6">
				<p className="text-sm text-slate-400">Vérification de la session sécurisée...</p>
			</main>
		);
	}

	if (!session) {
		return (
			<main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 text-slate-100 p-6 md:p-12">
				<div className="max-w-5xl mx-auto space-y-10">
					<header className="text-center max-w-3xl mx-auto space-y-4">
						<div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
							🎁 1re réunion offerte (jusqu’à 3 h d’audio, export Word inclus) • Stockage UE
						</div>
						<div className="flex items-center justify-center gap-3">
							<img src="/logo-mlabvox.png" alt="Logo M Lab Vox" className="w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-2xl object-contain bg-slate-950/60 p-2 border border-slate-700/70 shadow-lg shadow-blue-500/20" />
							<h1 className="text-3xl md:text-4xl font-extrabold tracking-tight text-white">
								M Lab Vox <span className="text-xs font-semibold px-2.5 py-1 bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded-full align-middle">M DIGITAL LAB</span>
							</h1>
						</div>
						<p className="text-slate-300 text-sm md:text-base leading-relaxed">
							Transformez vos enregistrements audio de réunions de CSE en projets de procès-verbaux structurés et prêts pour export Word (.docx), avec suppression automatique des fichiers audio après traitement.
						</p>
					</header>

					<section className="grid grid-cols-1 md:grid-cols-3 gap-6">
						<div className="bg-slate-900/90 border border-slate-800 p-6 rounded-2xl shadow-xl flex flex-col justify-between space-y-5">
							<div className="space-y-2">
								<h2 className="text-lg font-bold text-white">Essentiel</h2>
								<p className="text-xs text-slate-400">Idéal pour les petits CSE (1 réunion mensuelle confortable)</p>
								<p className="text-3xl font-extrabold text-white pt-2">
									49 € <span className="text-xs font-normal text-slate-400">/ mois</span>
								</p>
								<ul className="text-xs text-slate-300 space-y-2 pt-3 border-t border-slate-800">
									<li>✓ <strong>Jusqu’à 5 heures</strong> d’audio / mois</li>
									<li>✓ Export Word (.docx) &amp; relecture directe</li>
									<li>✓ Suppression auto des audios (RGPD)</li>
								</ul>
							</div>
							<div className="space-y-2">
								<a href={STRIPE_LINKS.essentiel} target="_blank" rel="noopener noreferrer" className="block text-center w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">S’abonner — 49 € / mois</a>
								<a href="#connexion-cse" className="block text-center w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-medium transition">Ou tester avec la 1re réunion offerte</a>
							</div>
						</div>

						<div className="bg-slate-900/95 border-2 border-blue-500/70 p-6 rounded-2xl shadow-2xl flex flex-col justify-between space-y-5 relative">
							<span className="absolute -top-3 right-4 bg-blue-600 text-white text-[11px] font-bold px-3 py-0.5 rounded-full">Le plus choisi</span>
							<div className="space-y-2">
								<h2 className="text-lg font-bold text-white">Pro</h2>
								<p className="text-xs text-slate-400">Pour les CSE actifs (réunions ordinaires, extraordinaires, CSSCT)</p>
								<p className="text-3xl font-extrabold text-white pt-2">89 € <span className="text-xs font-normal text-slate-400">/ mois</span></p>
								<ul className="text-xs text-slate-300 space-y-2 pt-3 border-t border-slate-800">
									<li>✓ <strong>Jusqu’à 12 heures</strong> d’audio / mois</li>
									<li>✓ Multi-fichiers par séance &amp; export Word (.docx)</li>
									<li>✓ Support prioritaire &amp; suppression auto (RGPD)</li>
								</ul>
							</div>
							<div className="space-y-2">
								<a href={STRIPE_LINKS.pro} target="_blank" rel="noopener noreferrer" className="block text-center w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition shadow-lg shadow-blue-600/20">S’abonner — 89 € / mois</a>
								<a href="#connexion-cse" className="block text-center w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-medium transition">Ou tester avec la 1re réunion offerte</a>
							</div>
						</div>

						<div className="bg-slate-900/90 border border-slate-800 p-6 rounded-2xl shadow-xl flex flex-col justify-between space-y-5">
							<div className="space-y-2">
								<h2 className="text-lg font-bold text-white">Grand CSE</h2>
								<p className="text-xs text-slate-400">Structures multi-sites, commissions multiples &amp; volumes importants</p>
								<p className="text-3xl font-extrabold text-white pt-2">149 € <span className="text-xs font-normal text-slate-400">/ mois</span></p>
								<ul className="text-xs text-slate-300 space-y-2 pt-3 border-t border-slate-800">
									<li>✓ <strong>Jusqu’à 25 heures</strong> d’audio / mois</li>
									<li>✓ Traitement prioritaire &amp; export Word (.docx)</li>
									<li>✓ Facturation adaptée aux besoins du CSE</li>
								</ul>
							</div>
							<div className="space-y-2">
								<a href={STRIPE_LINKS.grandCse} target="_blank" rel="noopener noreferrer" className="block text-center w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">S’abonner — 149 € / mois</a>
								<a href="#connexion-cse" className="block text-center w-full py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-medium transition">Ou demander un accès / essai</a>
							</div>
						</div>
					</section>

					<div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 text-xs text-slate-300 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
						<div className="space-y-1">
							<p><strong>Besoin de quelques heures en fin de mois ?</strong> Recharge ponctuelle de <strong>+4 heures d’audio à 29 €</strong> (valable 60 jours, sans changer d’abonnement).</p>
							<p className="text-slate-400">TVA non applicable, art. 293 B du CGI</p>
						</div>
						<a href={STRIPE_LINKS.recharge4h} target="_blank" rel="noopener noreferrer" className="shrink-0 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition shadow-lg shadow-emerald-600/20">+ Acheter la recharge +4h (29 €)</a>
					</div>

					<section id="connexion-cse" className="max-w-md mx-auto bg-slate-900/90 backdrop-blur border border-slate-800 p-8 rounded-2xl shadow-2xl space-y-6">
						<div>
							<h2 className="text-xl font-bold text-white">Connexion à votre espace CSE</h2>
							<p className="text-slate-400 text-xs mt-1 leading-relaxed">Connectez-vous avec vos identifiants ou écrivez à{' '}<a href="mailto:mdigitallab69@gmail.com?subject=Demande%201re%20r%C3%A9union%20gratuite%20-%20M%20Lab%20Vox" className="text-blue-400 underline hover:text-blue-300">mdigitallab69@gmail.com</a>{' '}pour activer votre 1re réunion gratuite.</p>
							<a href="mailto:mdigitallab69@gmail.com?subject=Demande%20d%27acc%C3%A8s%20%2F%201re%20r%C3%A9union%20gratuite%20-%20M%20Lab%20Vox&body=Bonjour%2C%20je%20souhaite%20demander%20l%27activation%20de%20mon%20acc%C3%A8s%20M%20Lab%20Vox%20pour%20notre%20CSE." className="mt-3 inline-flex items-center justify-center w-full py-2.5 px-4 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold transition">✉️ Demander ma 1re réunion gratuite par e-mail</a>
							<p className="mt-2.5 text-center text-xs text-slate-300 select-all">Contact direct : <a href="mailto:mdigitallab69@gmail.com?subject=Demande%201re%20r%C3%A9union%20gratuite%20-%20M%20Lab%20Vox" className="font-semibold text-blue-400 underline hover:text-blue-300">mdigitallab69@gmail.com</a></p>
						</div>

						<form onSubmit={handleLogin} className="space-y-4">
							<div>
								<label className="block text-sm font-medium text-slate-300 mb-1.5">Adresse e-mail</label>
								<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="secretaire.cse@entreprise.fr" className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-slate-100 focus:outline-none focus:border-blue-500 transition" required />
							</div>
							<div>
								<label className="block text-sm font-medium text-slate-300 mb-1.5">Mot de passe</label>
								<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-slate-100 focus:outline-none focus:border-blue-500 transition" required />
							</div>
							{authError && <div className="p-3 bg-red-950/50 border border-red-800 text-red-300 rounded-xl text-xs">⚠️ {authError}</div>}
							<button type="submit" disabled={signingIn} className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:from-slate-700 disabled:to-slate-700 text-white font-semibold py-3.5 rounded-xl transition shadow-lg shadow-blue-600/20">{signingIn ? 'Connexion en cours...' : 'Se connecter à M Lab Vox'}</button>
						</form>
					</section>
				</div>

				{renderFooter()}
			</main>
		);
	}

	return (
		<main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 text-slate-100 p-6 md:p-12">
			<div className="max-w-4xl mx-auto space-y-8">
				<header className="flex flex-col md:flex-row md:items-center justify-between border-b border-slate-800 pb-6 gap-4">
					<div className="flex items-center gap-3">
						<img src="/logo-mlabvox.png" alt="Logo M Lab Vox" className="w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-2xl object-contain bg-slate-950/60 p-2 border border-slate-700/70 shadow-lg shadow-blue-500/20" />
						<div>
							<h1 className="text-3xl font-extrabold tracking-tight text-white flex items-center gap-2">M Lab Vox <span className="text-xs font-semibold px-2.5 py-1 bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded-full">M DIGITAL LAB</span></h1>
							<p className="text-slate-400 text-sm mt-0.5">Plateforme sécurisée de retranscription et rédaction automatisée de PV de CSE</p>
						</div>
					</div>
					<div className="flex flex-wrap items-center gap-3 self-start md:self-auto">
						<div className="bg-slate-900/80 border border-slate-800 px-3.5 py-2 rounded-xl text-xs text-slate-300">🔒 {session.user.email}</div>
						<button type="button" onClick={handleLogout} className="bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3.5 py-2 rounded-xl text-xs font-medium text-slate-200 transition cursor-pointer">Déconnexion</button>
					</div>
				</header>

				<form onSubmit={handleGenerate} className="bg-slate-900/90 backdrop-blur border border-slate-800 p-6 md:p-8 rounded-2xl shadow-2xl space-y-6">
					<h2 className="text-xl font-semibold text-slate-200 border-b border-slate-800 pb-3 flex items-center gap-2"><span>🎙️</span> Paramètres de la séance</h2>
					<div className="grid grid-cols-1 md:grid-cols-2 gap-6">
						<div><label className="block text-sm font-medium text-slate-300 mb-2">Intitulé de la réunion</label><input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-slate-100 focus:outline-none focus:border-blue-500 transition" required /></div>
						<div><label className="block text-sm font-medium text-slate-300 mb-2">Date de la séance</label><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-slate-100 focus:outline-none focus:border-blue-500 transition" required /></div>
					</div>
					<div>
						<label className="block text-sm font-medium text-slate-300 mb-2">Enregistrements audio (Sélectionnez un ou plusieurs fichiers MP3, WAV, M4A...)</label>
						<div className="border-2 border-dashed border-slate-700 hover:border-blue-500 transition rounded-2xl p-6 bg-slate-950 text-center cursor-pointer">
							<input type="file" accept="audio/*" multiple onChange={(e) => setFiles(Array.from(e.target.files || []))} className="w-full text-sm text-slate-400 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-sm file:font-semibold file:bg-blue-600 file:text-white hover:file:bg-blue-700 cursor-pointer" required />
							{files.length > 0 && <p className="text-xs text-blue-400 mt-3 font-medium">{files.length} fichier(s) sélectionné(s) : {files.map((f) => f.name).join(', ')}</p>}
						</div>
					</div>

					<ParticipantsSelector onSelectionChange={setSelectedAttendees} />
					{error && <div className="p-4 bg-red-950/50 border border-red-800 text-red-300 rounded-xl text-sm">⚠️ {error}</div>}
					<div className="flex items-start gap-2 my-4 p-3 bg-slate-800/80 border border-slate-700 rounded-lg text-left">
						<input id="rgpd-consent" type="checkbox" checked={hasConsented} onChange={(e) => setHasConsented(e.target.checked)} className="mt-1 h-4 w-4 rounded border-slate-500 text-blue-500 focus:ring-blue-500 cursor-pointer" required />
						<label htmlFor="rgpd-consent" className="text-xs text-slate-300 cursor-pointer leading-relaxed">En important cet enregistrement, je certifie agir au nom du CSE et avoir préalablement informé l’ensemble des participants de la réunion de l’enregistrement audio et de son traitement automatisé, conformément à notre{' '}<Link href="/confidentialite-cgv" target="_blank" className="text-blue-400 underline hover:text-blue-300">Politique de confidentialité (RGPD)</Link>.</label>
					</div>
					<button type="submit" disabled={loading || !hasConsented} className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:from-slate-700 disabled:to-slate-700 text-white font-semibold py-4 rounded-xl transition shadow-lg shadow-blue-600/20 flex items-center justify-center gap-3 text-base">
						{loading ? <><svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>Envoi vers le stockage sécurisé et rédaction en cours...</> : <>⚡ Générer le Procès-Verbal unifié</>}
					</button>
				</form>

				{pvResult && <section className="bg-slate-900/90 backdrop-blur border border-slate-800 p-6 md:p-8 rounded-2xl shadow-2xl space-y-4">
					<div className="flex flex-col sm:flex-row items-start sm:items-center justify-between border-b border-slate-800 pb-4 gap-4">
						<div><h2 className="text-xl font-bold text-white flex items-center gap-2"><span>📄</span> Projet de Procès-Verbal généré</h2><p className="text-xs text-slate-400 mt-0.5">Vous pouvez relire, modifier directement le texte ou le télécharger.</p></div>
						<div className="flex items-center gap-3">
							<button type="button" onClick={handleDownloadWord} className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium px-5 py-2.5 rounded-xl text-sm transition shadow-lg shadow-emerald-600/20 flex items-center gap-2"><span>📥</span> Télécharger en Word (.docx)</button>
							<button type="button" onClick={() => { const ok = window.confirm('Voulez-vous vraiment effacer ce procès-verbal ? Cette action est irréversible.'); if (ok) { setPvResult(''); setFiles([]); setError(''); } }} className="px-4 py-2.5 rounded-xl text-sm font-medium bg-red-600/80 hover:bg-red-600 text-white transition cursor-pointer">Effacer le PV</button>
						</div>
					</div>
					<textarea value={pvResult} onChange={(e) => setPvResult(e.target.value)} rows={22} className="w-full bg-slate-950 border border-slate-800 rounded-xl p-4 font-mono text-xs md:text-sm text-slate-300 leading-relaxed focus:outline-none focus:border-blue-500 transition" />
				</section>}
			</div>

			{renderFooter()}
		</main>
	);
}
