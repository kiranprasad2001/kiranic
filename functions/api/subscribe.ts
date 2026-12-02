// Cloudflare Pages Function: POST /api/subscribe
// (moved from src/pages/api/subscribe.ts when the site went fully static on Astro 7)

interface Env {
    DB: D1Database;
    RESEND_API_KEY?: string;
}

// Simple in-memory rate limiter: max 5 requests per IP per minute
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW = 60_000;

function isRateLimited(ip: string): boolean {
    const now = Date.now();
    const entry = rateLimitMap.get(ip);
    if (!entry || now > entry.resetAt) {
        rateLimitMap.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW });
        return false;
    }
    entry.count++;
    return entry.count > RATE_LIMIT_MAX;
}

// Minimum time between confirmation emails to the same unconfirmed address
const RESEND_INTERVAL = 24 * 60 * 60 * 1000;

async function sendConfirmationEmail(apiKey: string, email: string, token: string) {
    const confirmUrl = `https://kiranic.com/confirm?token=${token}`;
    const html = `
        <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #1e293b;">
            <h2 style="margin: 0 0 12px;">Confirm your subscription</h2>
            <p>Someone (hopefully you) asked to get the weekly AI Slop newsletter from kiranic.com at this address.</p>
            <p style="margin: 24px 0;">
                <a href="${confirmUrl}" style="background: #292330; color: #ffffff; padding: 12px 20px; border-radius: 8px; text-decoration: none; display: inline-block;">Confirm subscription</a>
            </p>
            <p style="font-size: 13px; color: #64748b;">If this wasn't you, ignore this email and you won't hear from us again.</p>
        </div>
    `;

    const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            from: 'Kiranic AI <kp@news.kiranic.com>',
            to: email,
            subject: 'Confirm your kiranic.com newsletter subscription',
            html
        })
    });

    if (!res.ok) {
        throw new Error(`Resend failed: ${res.status} ${await res.text()}`);
    }
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
    const clientAddress = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (isRateLimited(clientAddress)) {
        return new Response(JSON.stringify({ message: "Too many requests. Please try again later." }), { status: 429 });
    }

    try {
        const formData = await request.formData();
        const email = formData.get('email')?.toString().trim();

        if (!email) {
            return new Response(JSON.stringify({ message: "Email is missing from request" }), { status: 400 });
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return new Response(JSON.stringify({
                message: "That doesn't look like a valid email address."
            }), { status: 400 });
        }

        // D1 binding and secrets come from the Pages project settings
        const db = env.DB;
        const resendKey = env.RESEND_API_KEY;

        if (!db) {
            throw new Error("Database binding 'DB' is missing");
        }
        if (!resendKey) {
            throw new Error("RESEND_API_KEY is not set in the Pages environment");
        }

        // Same reply whether or not the address is already on the list,
        // so the form can't be used to check who is subscribed.
        const okResponse = new Response(JSON.stringify({
            message: "Almost there! Check your inbox and click the link to confirm."
        }), { status: 200 });

        const { results } = await db
            .prepare("SELECT token, confirmed, confirm_sent_at FROM subscribers WHERE email = ?")
            .bind(email)
            .all();
        const existing = results[0] as { token: string; confirmed: number; confirm_sent_at: string | null } | undefined;

        if (existing?.confirmed) {
            return okResponse;
        }

        let token: string;
        if (existing) {
            // Unconfirmed: resend at most once a day so the form can't be used to spam someone
            const lastSent = existing.confirm_sent_at ? Date.parse(existing.confirm_sent_at + 'Z') : 0;
            if (Date.now() - lastSent < RESEND_INTERVAL) {
                return okResponse;
            }
            token = existing.token;
        } else {
            token = crypto.randomUUID();
            await db.prepare("INSERT INTO subscribers (email, token, confirmed) VALUES (?, ?, 0)")
                .bind(email, token)
                .run();
        }

        await sendConfirmationEmail(resendKey, email, token);

        await db.prepare("UPDATE subscribers SET confirm_sent_at = CURRENT_TIMESTAMP WHERE email = ?")
            .bind(email)
            .run();

        return okResponse;

    } catch (error: any) {
        console.error('Subscription error:', error);
        return new Response(JSON.stringify({
            message: "Something went wrong on our side. Please try again later."
        }), { status: 500 });
    }
};
