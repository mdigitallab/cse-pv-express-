import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET || '';

function verifyStripeSignature(rawBody: string, signatureHeader: string, secret: string): boolean {
	try {
		const parts = signatureHeader.split(',').reduce((acc: Record<string, string[]>, part) => {
			const [key, value] = part.split('=');
			if (key && value) {
				acc[key] = acc[key] || [];
				acc[key].push(value);
			}
			return acc;
		}, {});

		const timestamp = parts['t']?.[0];
		const signatures = parts['v1'] || [];
		if (!timestamp || signatures.length === 0) return false;

		const signedPayload = `${timestamp}.${rawBody}`;
		const expectedSignature = crypto
			.createHmac('sha256', secret)
			.update(signedPayload, 'utf8')
			.digest('hex');

		return signatures.some((sig) => {
			const sigBuf = Buffer.from(sig, 'hex');
			const expBuf = Buffer.from(expectedSignature, 'hex');
			return sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);
		});
	} catch {
		return false;
	}
}

function getPlanFromAmount(amountTotalCents: number): { plan: string; minutes: number; isTopup: boolean } | null {
	switch (amountTotalCents) {
		case 4900: // Essentiel — 49 € (5h = 300 min)
			return { plan: 'essentiel', minutes: 300, isTopup: false };
		case 8900: // Pro — 89 € (12h = 720 min)
			return { plan: 'pro', minutes: 720, isTopup: false };
		case 14900: // Grand CSE — 149 € (25h = 1500 min)
			return { plan: 'grand_cse', minutes: 1500, isTopup: false };
		case 2900: // Recharge +4h — 29 € (+240 min)
			return { plan: 'topup', minutes: 240, isTopup: true };
		default:
			return null;
	}
}

export async function POST(req: NextRequest) {
	try {
		if (!supabaseUrl || !supabaseServiceRoleKey || !stripeWebhookSecret) {
			return NextResponse.json(
				{ error: 'Variables d’environnement manquantes (Supabase ou STRIPE_WEBHOOK_SECRET).' },
				{ status: 500 }
			);
		}

		const rawBody = await req.text();
		const signature = req.headers.get('stripe-signature') || '';

		if (!signature || !verifyStripeSignature(rawBody, signature, stripeWebhookSecret)) {
			return NextResponse.json({ error: 'Signature Stripe invalide.' }, { status: 400 });
		}

		const event = JSON.parse(rawBody);
		const adminClient = createClient(supabaseUrl, supabaseServiceRoleKey);

		// 1. Paiement initial via Lien de paiement (Abonnement ou Recharge +4h)
		if (event.type === 'checkout.session.completed') {
			const session = event.data?.object;
			const customerEmail = (
				session?.customer_details?.email ||
				session?.customer_email ||
				''
			)
				.trim()
				.toLowerCase();
			const amountTotal = Number(session?.amount_total || 0);

			if (!customerEmail || !amountTotal) {
				return NextResponse.json({ received: true, ignored: 'E-mail ou montant manquant' });
			}

			const matchedPlan = getPlanFromAmount(amountTotal);
			if (!matchedPlan) {
				return NextResponse.json({ received: true, ignored: `Montant non reconnu : ${amountTotal}` });
			}

			const { data: existingQuota } = await adminClient
				.from('user_quotas')
				.select('*')
				.ilike('email', customerEmail)
				.single();

			if (existingQuota) {
				const newMinutes = matchedPlan.isTopup
					? (existingQuota.minutes_remaining || 0) + matchedPlan.minutes
					: matchedPlan.minutes;
				const newPlan = matchedPlan.isTopup ? existingQuota.plan : matchedPlan.plan;

				await adminClient
					.from('user_quotas')
					.update({
						plan: newPlan,
						minutes_remaining: newMinutes,
						updated_at: new Date().toISOString(),
					})
					.eq('user_id', existingQuota.user_id);
			}
		}

		// 2. Renouvellement mensuel automatique d'un abonnement
		if (event.type === 'invoice.paid') {
			const invoice = event.data?.object;
			// On ignore la toute première facture (déjà traitée par checkout.session.completed)
			if (invoice?.billing_reason === 'subscription_cycle') {
				const customerEmail = (invoice?.customer_email || '').trim().toLowerCase();
				const amountPaid = Number(invoice?.amount_paid || 0);
				const matchedPlan = getPlanFromAmount(amountPaid);

				if (customerEmail && matchedPlan && !matchedPlan.isTopup) {
					await adminClient
						.from('user_quotas')
						.update({
							plan: matchedPlan.plan,
							minutes_remaining: matchedPlan.minutes,
							updated_at: new Date().toISOString(),
						})
						.ilike('email', customerEmail);
				}
			}
		}

		return NextResponse.json({ received: true });
	} catch (err: any) {
		return NextResponse.json(
			{ error: err?.message || 'Erreur interne Webhook Stripe.' },
			{ status: 500 }
		);
	}
}
