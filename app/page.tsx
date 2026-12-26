'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { createClient, Session } from '@supabase/supabase-js';
import { Document, Packer, Paragraph, TextRun, HeadingLevel } from 'docx';
import { saveAs } from 'file-saver';
import ParticipantsSelector, { SelectedAttendee } from './ParticipantsSelector';
import { compressAudioToMp3 } from './compressAudio';

const supabase = createClient(
	process.env.NEXT_PUBLIC_SUPABASE_URL!,
	process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

const STRIPE_LINKS = {
	essentiel: 'https://buy.stripe.com/fZubJ21DQbt8fdv2Y28g008',
	pro: 'https://buy.stripe.com/14A6oIgyK7cS4yRfKO8g009',
	grandCse: 'https://buy.stripe.com/BJe14o2HU0Ou7L34268g00a',
	recharge4h: 'https://buy.stripe.com/7sY14ofuG7cS3uNdCG8g00b',
};

export default function Home() {
	const [session, setSession] = useState<Session | null>(null);
	const [authLoading, setAuthLoading] = useState(true);
	const [authMode, setAuthMode] = useState<'login' | 'signup' | 'forgot'>('signup');
	const [email, setEmail] = useState('');
	const [password, setPassword] = useState('');
	const [showPassword, setShowPassword] = useState(false);
	const [isResettingPassword, setIsResettingPassword] = useState(false);
	const [newPassword, setNewPassword] = useState('');
	const [showNewPassword, setShowNewPassword] = useState(false);
	const [authError, setAuthError] = useState('');
	const [authSuccess, setAuthSuccess] = useState('');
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
		} = supabase.auth.onAuthStateChange((event, updatedSession) => {
			setSession(updatedSession);
			if (event === 'PASSWORD_RECOVERY') setIsResettingPassword(true);
		});

		return () => subscription.unsubscribe();
	}, []);

	useEffect(() => {
		if (!session) return;
		const params = new URLSearchParams(window.location.search);
		const audioPath = params.get('audio_path');
		if (!audioPath) return;

		async function loadTransferredAudio() {
			const { data, error: downloadError } = await supabase.storage
				.from('audio-transfers')
				.download(audioPath!);

			if (downloadError) {
				setError(`Impossible de récupérer l'audio transféré : ${downloadError.message}`);
				return;
			}

			if (data) {
				const fichierAudio = new File([data], audioPath!, { type: 'audio/mpeg' });
				setFiles((prev) => [...prev, fichierAudio]);
				setAuthSuccess('Fichier audio compressé importé automatiquement depuis le compresseur !');

				await supabase.storage.from('audio-transfers').remove([audioPath!]);
				window.history.replaceState({}, '', window.location.pathname);
			}
		}

		loadTransferredAudio();
	}, [session]);

	const handleAuthSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		setSigningIn(true);
		setAuthError('');
		setAuthSuccess('');
		const cleanEmail = email.trim();

		if (authMode === 'forgot') {
			const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
				redirectTo: window.location.origin,
			});
			if (resetError) setAuthError(resetError.message || 'Impossible d’envoyer le lien de réinitialisation.');
			else setAuthSuccess('Un e-mail de réinitialisation vient d’être envoyé ! Cliquez sur le lien reçu pour choisir votre nouveau mot de passe.');
		} else if (authMode === 'signup') {
			const { data, error: signUpError } = await supabase.auth.signUp({ email: cleanEmail, password });
			if (signUpError) setAuthError(signUpError.message || 'Impossible de créer le compte. Vérifiez votre e-mail et votre mot de passe (6 caractères minimum).');
			else if (data.user && !data.session) {
				setAuthSuccess('Compte créé ! Vérifiez votre boîte e-mail pour confirmer votre adresse, puis connectez-vous.');
				setAuthMode('login');
			}
		} else {
			const { error: signInError } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
			if (signInError) setAuthError('Identifiants invalides ou e-mail non confirmé. Vérifiez votre adresse et votre mot de passe.');
		}
		setSigningIn(false);
	};

	const handleUpdatePassword = async (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		setSigningIn(true);
		setAuthError('');
		setAuthSuccess('');
		const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
		if (updateError) setAuthError(updateError.message || 'Erreur lors de la mise à jour du mot de passe.');
		else {
			setIsResettingPassword(false);
			setNewPassword('');
			setAuthSuccess('Votre nouveau mot de passe a bien été enregistré !');
		}
		setSigningIn(false);
	};

	const handleLogout = async () => {
		await supabase.auth.signOut();
		setPvResult('');
		setFiles([]);
		setError('');
		setIsResettingPassword(false);
	};

	const getStripeCheckoutUrl = (baseUrl: string, userEmail?: string) => {
		if (!userEmail) return baseUrl;
		const separator = baseUrl.includes('?') ? '&' : '?';
		return `${baseUrl}${separator}prefilled_email=${encodeURIComponent(userEmail)}`;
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
			const { data: { session: activeSession }, error: sessionError } = await supabase.auth.getSession();
			if (sessionError || !activeSession?.access_token) throw new Error('Session expirée ou non authentifiée. Veuillez vous reconnecter.');

			const fileUrls: { url: string; mimeType: string; name: string; path: string }[] = [];
			for (const file of files) {
				if (file.size > 480 * 1024 * 1024) {
					throw new Error(`Le fichier "${file.name}" dépasse 480 Mo (${Math.round(file.size / (1024 * 1024))} Mo). Veuillez le convertir en MP3 ou le découper avant de l'importer.`);
				}

				const optimizedFile = await compressAudioToMp3(file);
				const cleanName = `${activeSession.user.id}/${Date.now()}_${optimizedFile.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
				const { error: uploadError } = await supabase.storage.from('audios').upload(cleanName, optimizedFile);
				if (uploadError) throw new Error(`Erreur envoi audio vers le stockage : ${uploadError.message}`);
				uploadedPaths.push(cleanName);

				const { data: signedData, error: signedError } = await supabase.storage.from('audios').createSignedUrl(cleanName, 3600);
				if (signedError || !signedData?.signedUrl) throw new Error(`Impossible de générer le lien sécurisé pour "${optimizedFile.name}".`);
				fileUrls.push({ url: signedData.signedUrl, mimeType: optimizedFile.type || 'audio/mp3', name: optimizedFile.name, path: cleanName });
			}
			const res = await fetch('/api/generate-pv', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${activeSession.access_token}` },
				body: JSON.stringify({ title, date, fileUrls, attendees: selectedAttendees }),
			});
			const rawText = await res.text();
			let data: any = {};
			try { data = JSON.parse(rawText); } catch { throw new Error(`Réponse serveur inattendue : ${rawText.slice(0, 120)}`); }
			if (!res.ok) throw new Error(data.error || 'Erreur lors de la génération');
			setPvResult(data.pv || '');
		} catch (err: any) {
			setError(err.message || 'Une erreur est survenue.');
		} finally {
			if (uploadedPaths.length > 0) await supabase.storage.from('audios').remove(uploadedPaths);
			setLoading(false);
		}
	};

	const handleDownloadWord = async () => {
		if (!pvResult) return;
		const lines = pvResult.split('\n');
		const children: Paragraph[] = [
			new Paragraph({ text: `PROCÈS-VERBAL - ${title.toUpperCase()}`, heading: HeadingLevel.HEADING_1 }),
			new Paragraph({ text: `Date de la séance : ${date}`, spacing: { after: 300 } }),
		];
		lines.forEach((line) => {
			const cleanLine = line.replace(/\*\*/g, '').trim();
			if (!cleanLine) children.push(new Paragraph({ text: '' }));
			else if (line.startsWith('### ')) children.push(new Paragraph({ text: cleanLine.replace(/^###\s*/, ''), heading: HeadingLevel.HEADING_3, spacing: { before: 200, after: 100 } }));
			else if (line.startsWith('## ') || line.startsWith('# ')) children.push(new Paragraph({ text: cleanLine.replace(/^#+\s*/, ''), heading: HeadingLevel.HEADING_2, spacing: { before: 240, after: 120 } }));
			else children.push(new Paragraph({ children: [new TextRun(cleanLine)], spacing: { after: 100 } }));
		});
		const doc = new Document({ sections: [{ children }] });
		const blob = await Packer.toBlob(doc);
		saveAs(blob, `M_Labvox_PV_CSE_${date}.docx`);
	};

	const renderFooter = () => (
		<footer className="max-w-5xl mx-auto mt-12 pt-6 border-t border-slate-800/80 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
			<p>© {new Date().getFullYear()} M Digital Lab — Michel Bénard (SIRET 10774374200010)</p>
			<div className="flex flex-wrap items-center gap-4">
				<Link href="/mentions-legales" className="hover:text-blue-400 transition">Mentions légales</Link>
				<Link href="/confidentialite-cgv" className="hover:text-blue-400 transition">Confidentialité (RGPD) &amp; CGV / CGU</Link>
			</div>
		</footer>
	);

	if (authLoading) return <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 text-slate-100 flex items-center justify-center p-6"><p className="text-sm text-slate-400">Vérification de la session sécurisée...</p></main>;

	if (!session) {
		return (
			<main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 text-slate-100 p-6 md:p-12">
				<div className="max-w-5xl mx-auto space-y-10">
					<header className="text-center max-w-3xl mx-auto space-y-4">
						<div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">🎁 1re réunion offerte (jusqu’à 3 h d’audio, export Word inclus) • Stockage UE</div>
						<div className="flex items-center justify-center gap-3"><img src="/logo-mlabvox.png" alt="Logo M Lab Vox" className="w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-2xl object-contain bg-slate-950/60 p-2 border border-slate-700/70 shadow-lg shadow-blue-500/20" /><h1 className="text-3xl md:text-4xl font-extrabold tracking-tight text-white">M Lab Vox <span className="text-xs font-semibold px-2.5 py-1 bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded-full align-middle">M DIGITAL LAB</span></h1></div>
						<p className="text-slate-300 text-sm md:text-base leading-relaxed">Transformez vos enregistrements audio de réunions de CSE en projets de procès-verbaux structurés et prêts pour export Word (.docx), avec suppression automatique des fichiers audio après traitement.</p>
					</header>

					<section className="grid grid-cols-1 md:grid-cols-3 gap-6">
						<div className="bg-slate-900/90 border border-slate-800 p-6 rounded-2xl shadow-xl flex flex-col justify-between space-y-5"><div className="space-y-2"><h2 className="text-lg font-bold text-white">Essentiel</h2><p className="text-xs text-slate-400">Idéal pour les petits CSE (1 réunion mensuelle confortable)</p><p className="text-3xl font-extrabold text-white pt-2">49 € <span className="text-xs font-normal text-slate-400">/ mois</span></p><ul className="text-xs text-slate-300 space-y-2 pt-3 border-t border-slate-800"><li>✓ <strong>Jusqu’à 5 heures</strong> d’audio / mois</li><li>✓ Export Word (.docx) &amp; relecture directe</li><li>✓ Suppression auto des audios (RGPD)</li></ul></div><a href="#connexion-cse" onClick={() => setAuthMode('signup')} className="block text-center w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition">Créer mon compte (1re réunion offerte)</a></div>
						<div className="bg-slate-900/95 border-2 border-blue-500/70 p-6 rounded-2xl shadow-2xl flex flex-col justify-between space-y-5 relative"><span className="absolute -top-3 right-4 bg-blue-600 text-white text-[11px] font-bold px-3 py-0.5 rounded-full">Le plus choisi</span><div className="space-y-2"><h2 className="text-lg font-bold text-white">Pro</h2><p className="text-xs text-slate-400">Pour les CSE actifs (réunions ordinaires, extraordinaires, CSSCT)</p><p className="text-3xl font-extrabold text-white pt-2">89 € <span className="text-xs font-normal text-slate-400">/ mois</span></p><ul className="text-xs text-slate-300 space-y-2 pt-3 border-t border-slate-800"><li>✓ <strong>Jusqu’à 12 heures</strong> d’audio / mois</li><li>✓ Multi-fichiers par séance &amp; export Word (.docx)</li><li>✓ Support prioritaire &amp; suppression auto (RGPD)</li></ul></div><a href="#connexion-cse" onClick={() => setAuthMode('signup')} className="block text-center w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition shadow-lg shadow-blue-600/20">Créer mon compte (1re réunion offerte)</a></div>
						<div className="bg-slate-900/90 border border-slate-800 p-6 rounded-2xl shadow-xl flex flex-col justify-between space-y-5"><div className="space-y-2"><h2 className="text-lg font-bold text-white">Grand CSE</h2><p className="text-xs text-slate-400">Structures multi-sites, commissions multiples &amp; volumes importants</p><p className="text-3xl font-extrabold text-white pt-2">149 € <span className="text-xs font-normal text-slate-400">/ mois</span></p><ul className="text-xs text-slate-300 space-y-2 pt-3 border-t border-slate-800"><li>✓ <strong>Jusqu’à 25 heures</strong> d’audio / mois</li><li>✓ Traitement prioritaire &amp; export Word (.docx)</li><li>✓ Facturation adaptée aux besoins du CSE</li></ul></div><a href="#connexion-cse" onClick={() => setAuthMode('signup')} className="block text-center w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition">Créer mon compte / s’abonner</a></div>
					</section>

					<div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 text-xs text-slate-300 flex flex-col md:flex-row items-start md:items-center justify-between gap-3"><p><strong>Besoin de quelques heures en fin de mois ?</strong> Recharge ponctuelle de <strong>+4 heures d’audio à 29 €</strong> (valable 60 jours, disponible dès votre espace connecté).</p><span className="text-slate-400 shrink-0">TVA non applicable, art. 293 B du CGI</span></div>

					<section id="connexion-cse" className="max-w-md mx-auto bg-slate-900/90 backdrop-blur border border-slate-800 p-8 rounded-2xl shadow-2xl space-y-6">
						<div className="grid grid-cols-2 gap-2 p-1 bg-slate-950 rounded-xl border border-slate-800"><button type="button" onClick={() => { setAuthMode('signup'); setAuthError(''); setAuthSuccess(''); }} className={`py-2.5 rounded-lg text-xs font-semibold transition cursor-pointer ${authMode === 'signup' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'}`}>Créer un compte</button><button type="button" onClick={() => { setAuthMode('login'); setAuthError(''); setAuthSuccess(''); }} className={`py-2.5 rounded-lg text-xs font-semibold transition cursor-pointer ${authMode === 'login' || authMode === 'forgot' ? 'bg-blue-600 text-white shadow' : 'text-slate-400 hover:text-white'}`}>Se connecter</button></div>
						<div><h2 className="text-xl font-bold text-white">{authMode === 'forgot' ? 'Réinitialiser votre mot de passe' : authMode === 'signup' ? 'Créer votre espace CSE gratuit' : 'Connexion à votre espace CSE'}</h2><p className="text-slate-400 text-xs mt-1 leading-relaxed">{authMode === 'forgot' ? 'Saisissez votre adresse e-mail ci-dessous pour recevoir un lien sécurisé de réinitialisation.' : authMode === 'signup' ? 'Inscrivez-vous en 10 secondes pour tester votre 1re réunion offerte ou souscrire directement à un abonnement.' : 'Accédez à votre espace M Lab Vox avec votre adresse e-mail et votre mot de passe.'}</p></div>
						<form onSubmit={handleAuthSubmit} className="space-y-4">
							<div><label className="block text-sm font-medium text-slate-300 mb-1.5">Adresse e-mail professionnelle / CSE</label><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="secretaire.cse@entreprise.fr" className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-slate-100 focus:outline-none focus:border-blue-500 transition" required /></div>
							{authMode !== 'forgot' && <div><div className="flex items-center justify-between mb-1.5"><label className="block text-sm font-medium text-slate-300">{authMode === 'signup' ? 'Mot de passe (6 caractères min.)' : 'Mot de passe'}</label>{authMode === 'login' && <button type="button" onClick={() => { setAuthMode('forgot'); setAuthError(''); setAuthSuccess(''); }} className="text-xs text-blue-400 hover:text-blue-300 underline cursor-pointer">Mot de passe oublié ?</button>}</div><div className="relative"><input type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" minLength={6} className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 pr-24 text-slate-100 focus:outline-none focus:border-blue-500 transition" required /><button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 transition cursor-pointer">{showPassword ? '🙈 Masquer' : '👁️ Afficher'}</button></div></div>}
							{authError && <div className="p-3 bg-red-950/50 border border-red-800 text-red-300 rounded-xl text-xs">⚠️ {authError}</div>}{authSuccess && <div className="p-3 bg-emerald-950/60 border border-emerald-700 text-emerald-300 rounded-xl text-xs">✅ {authSuccess}</div>}
							<button type="submit" disabled={signingIn} className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:from-slate-700 disabled:to-slate-700 text-white font-semibold py-3.5 rounded-xl transition shadow-lg shadow-blue-600/20 cursor-pointer">{signingIn ? 'Traitement en cours...' : authMode === 'forgot' ? 'Envoyer le lien de réinitialisation' : authMode === 'signup' ? 'Créer mon espace CSE gratuit' : 'Se connecter à M Lab Vox'}</button>
							{authMode === 'forgot' && <button type="button" onClick={() => { setAuthMode('login'); setAuthError(''); setAuthSuccess(''); }} className="w-full text-center text-xs text-slate-400 hover:text-white underline cursor-pointer pt-1">← Retour à la connexion</button>}
						</form>
						<p className="text-center text-xs text-slate-400">Une question avant de démarrer ? <a href="mailto:mdigitallab69@gmail.com?subject=Question%20-%20M%20Lab%20Vox" className="text-blue-400 underline hover:text-blue-300">mdigitallab69@gmail.com</a></p>
					</section>
				</div>{renderFooter()}
			</main>
		);
	}

	return (
		<main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 text-slate-100 p-6 md:p-12">
			<div className="max-w-4xl mx-auto space-y-8">
				<header className="flex flex-col md:flex-row md:items-center justify-between border-b border-slate-800 pb-6 gap-4"><div><div className="flex items-center gap-3"><img src="/logo-mlabvox.png" alt="Logo M Lab Vox" className="w-24 h-24 sm:w-28 sm:h-28 shrink-0 rounded-2xl object-contain bg-slate-950/60 p-2 border border-slate-700/70 shadow-lg shadow-blue-500/20" /><div><h1 className="text-3xl font-extrabold tracking-tight text-white flex items-center gap-2">M Lab Vox <span className="text-xs font-semibold px-2.5 py-1 bg-blue-500/20 text-blue-400 border border-blue-500/30 rounded-full">M DIGITAL LAB</span></h1><p className="text-slate-400 text-sm mt-0.5">Plateforme sécurisée de retranscription et rédaction automatisée de PV de CSE</p></div></div></div><div className="flex flex-wrap items-center gap-3 self-start md:self-auto"><div className="bg-slate-900/80 border border-slate-800 px-3.5 py-2 rounded-xl text-xs text-slate-300">🔒 {session.user.email}</div><button type="button" onClick={handleLogout} className="bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3.5 py-2 rounded-xl text-xs font-medium text-slate-200 transition cursor-pointer">Déconnexion</button></div></header>
				{authSuccess && <div className="p-4 bg-emerald-950/60 border border-emerald-700 text-emerald-300 rounded-xl text-sm flex items-center justify-between"><span>✅ {authSuccess}</span><button type="button" onClick={() => setAuthSuccess('')} className="text-xs underline ml-4 cursor-pointer">Fermer</button></div>}
				{isResettingPassword && <section className="bg-blue-950/40 border-2 border-blue-500/70 p-6 rounded-2xl shadow-2xl space-y-4"><h2 className="text-lg font-bold text-white">🔑 Définir votre nouveau mot de passe</h2><p className="text-xs text-slate-300">Saisissez le nouveau mot de passe que vous souhaitez utiliser pour votre compte ({session.user.email}).</p><form onSubmit={handleUpdatePassword} className="flex flex-col sm:flex-row gap-3"><div className="relative flex-1"><input type={showNewPassword ? 'text' : 'password'} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="Nouveau mot de passe (6 caractères min.)" minLength={6} className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 pr-24 text-slate-100 focus:outline-none focus:border-blue-500 transition" required /><button type="button" onClick={() => setShowNewPassword(!showNewPassword)} className="absolute right-2.5 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 transition cursor-pointer">{showNewPassword ? '🙈 Masquer' : '👁️ Afficher'}</button></div><button type="submit" disabled={signingIn} className="px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold transition cursor-pointer">{signingIn ? 'Enregistrement...' : 'Enregistrer le mot de passe'}</button></form>{authError && <div className="p-3 bg-red-950/50 border border-red-800 text-red-300 rounded-xl text-xs">⚠️ {authError}</div>}</section>}

				<form onSubmit={handleGenerate} className="bg-slate-900/90 backdrop-blur border border-slate-800 p-6 md:p-8 rounded-2xl shadow-2xl space-y-6">
					<h2 className="text-xl font-semibold text-slate-200 border-b border-slate-800 pb-3 flex items-center gap-2"><span>🎙️</span> Paramètres de la séance</h2>
					<div className="grid grid-cols-1 md:grid-cols-2 gap-6"><div><label className="block text-sm font-medium text-slate-300 mb-2">Intitulé de la réunion</label><input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-slate-100 focus:outline-none focus:border-blue-500 transition" required /></div><div><label className="block text-sm font-medium text-slate-300 mb-2">Date de la séance</label><input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 text-slate-100 focus:outline-none focus:border-blue-500 transition" required /></div></div>
					<div>
						<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
							<label className="block text-sm font-medium text-slate-300">
								Enregistrements audio (Sélectionnez un ou plusieurs fichiers MP3, WAV, M4A...)
							</label>
							<a
								href="https://compresseur.mdigitallab.com"
								className="text-xs font-semibold text-cyan-400 hover:text-cyan-300 underline shrink-0 transition"
							>
								Fichier trop lourd ? Compressez-le ici →
							</a>
						</div>
						<div className="border-2 border-dashed border-slate-700 hover:border-blue-500 transition rounded-2xl p-6 bg-slate-950 text-center cursor-pointer">
							<input type="file" accept="audio/*" multiple onChange={(e) => setFiles(Array.from(e.target.files || []))} className="w-full text-sm text-slate-400 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border-0 file:text-sm file:font-semibold file:bg-blue-600 file:text-white hover:file:bg-blue-700 cursor-pointer" required={files.length === 0} />
							{files.length > 0 && <p className="text-xs text-blue-400 mt-3 font-medium">{files.length} fichier(s) sélectionné(s) : {files.map((f) => f.name).join(', ')}</p>}
						</div>
					</div>
					<ParticipantsSelector onSelectionChange={setSelectedAttendees} />
					{error && <div className="p-4 bg-red-950/50 border border-red-800 text-red-300 rounded-xl text-sm">⚠️ {error}</div>}
					<div className="flex items-start gap-2 my-4 p-3 bg-slate-800/80 border border-slate-700 rounded-lg text-left"><input id="rgpd-consent" type="checkbox" checked={hasConsented} onChange={(e) => setHasConsented(e.target.checked)} className="mt-1 h-4 w-4 rounded border-slate-500 text-blue-500 focus:ring-blue-500 cursor-pointer" required /><label htmlFor="rgpd-consent" className="text-xs text-slate-300 cursor-pointer leading-relaxed">En important cet enregistrement, je certifie agir au nom du CSE et avoir préalablement informé l’ensemble des participants de la réunion de l’enregistrement audio et de son traitement automatisé, conformément à notre <Link href="/confidentialite-cgv" target="_blank" className="text-blue-400 underline hover:text-blue-300">Politique de confidentialité (RGPD)</Link>.</label></div>
					<button type="submit" disabled={loading || !hasConsented} className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:from-slate-700 disabled:to-slate-700 text-white font-semibold py-4 rounded-xl transition shadow-lg shadow-blue-600/20 flex items-center justify-center gap-3 text-base">{loading ? <><svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>Envoi vers le stockage sécurisé et rédaction en cours...</> : <>⚡ Générer le Procès-Verbal unifié</>}</button>
				</form>

				{pvResult && <section className="bg-slate-900/90 backdrop-blur border border-slate-800 p-6 md:p-8 rounded-2xl shadow-2xl space-y-4"><div className="flex flex-col sm:flex-row items-start sm:items-center justify-between border-b border-slate-800 pb-4 gap-4"><div><h2 className="text-xl font-bold text-white flex items-center gap-2"><span>📄</span> Projet de Procès-Verbal généré</h2><p className="text-xs text-slate-400 mt-0.5">Vous pouvez relire, modifier directement le texte ou le télécharger.</p></div><div className="flex items-center gap-3"><button type="button" onClick={handleDownloadWord} className="bg-emerald-600 hover:bg-emerald-700 text-white font-medium px-5 py-2.5 rounded-xl text-sm transition shadow-lg shadow-emerald-600/20 flex items-center gap-2"><span>📥</span> Télécharger en Word (.docx)</button><button type="button" onClick={() => { const ok = window.confirm('Voulez-vous vraiment effacer ce procès-verbal ? Cette action est irréversible.'); if (ok) { setPvResult(''); setFiles([]); setError(''); } }} className="px-4 py-2.5 rounded-xl text-sm font-medium bg-red-600/80 hover:bg-red-600 text-white transition cursor-pointer">Effacer le PV</button></div></div><textarea value={pvResult} onChange={(e) => setPvResult(e.target.value)} rows={22} className="w-full bg-slate-950 border border-slate-800 rounded-xl p-4 font-mono text-xs md:text-sm text-slate-300 leading-relaxed focus:outline-none focus:border-blue-500 transition" /></section>}

				<section className="bg-slate-900/90 border border-slate-800 p-6 md:p-8 rounded-2xl shadow-2xl space-y-6"><div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-4"><div><h2 className="text-lg font-bold text-white">💳 Abonnements &amp; Recharge d’heures</h2><p className="text-xs text-slate-400">Activez une formule mensuelle ou ajoutez une recharge ponctuelle pour votre compte ({session.user.email}).</p></div><span className="text-[11px] text-slate-400">TVA non applicable, art. 293 B du CGI</span></div>
					<div className="grid grid-cols-1 md:grid-cols-3 gap-4"><div className="bg-slate-950/80 border border-slate-800 p-5 rounded-xl flex flex-col justify-between space-y-4"><div><h3 className="font-bold text-white">Essentiel — 49 € / mois</h3><p className="text-xs text-slate-400 mt-1">Jusqu’à 5 heures d’audio / mois</p></div><a href={getStripeCheckoutUrl(STRIPE_LINKS.essentiel, session.user.email)} target="_blank" rel="noopener noreferrer" className="block text-center w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">S’abonner (49 € / mois)</a></div><div className="bg-slate-950/90 border border-blue-500/60 p-5 rounded-xl flex flex-col justify-between space-y-4"><div><h3 className="font-bold text-white">Pro — 89 € / mois</h3><p className="text-xs text-slate-400 mt-1">Jusqu’à 12 heures d’audio / mois</p></div><a href={getStripeCheckoutUrl(STRIPE_LINKS.pro, session.user.email)} target="_blank" rel="noopener noreferrer" className="block text-center w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">S’abonner (89 € / mois)</a></div><div className="bg-slate-950/80 border border-slate-800 p-5 rounded-xl flex flex-col justify-between space-y-4"><div><h3 className="font-bold text-white">Grand CSE — 149 € / mois</h3><p className="text-xs text-slate-400 mt-1">Jusqu’à 25 heures d’audio / mois</p></div><a href={getStripeCheckoutUrl(STRIPE_LINKS.grandCse, session.user.email)} target="_blank" rel="noopener noreferrer" className="block text-center w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition">S’abonner (149 € / mois)</a></div></div>
					<div className="bg-slate-950/70 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"><p className="text-xs text-slate-300"><strong>Besoin de quelques heures supplémentaires ?</strong> Recharge ponctuelle <strong>+4 heures à 29 €</strong> (valable 60 jours).</p><a href={getStripeCheckoutUrl(STRIPE_LINKS.recharge4h, session.user.email)} target="_blank" rel="noopener noreferrer" className="shrink-0 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition">+ Acheter +4h (29 €)</a></div>
				</section>
				<div className="bg-blue-950/30 border border-blue-500/30 rounded-2xl p-4 text-xs text-slate-300 flex items-start sm:items-center gap-3">
					<span className="text-lg shrink-0">🖥️</span>
					<p className="leading-relaxed">
						<strong>Astuce accès direct :</strong> Installez <strong>M Lab Vox</strong> comme une application sur votre ordinateur ou téléphone (icône d’installation tout à droite de la barre d’adresse sur Chrome/Edge, ou <em>« Sur l’écran d’accueil »</em> sur mobile) pour y accéder en un clic.
					</p>
				</div>
			</div>
			{renderFooter()}
		</main>
	);
}