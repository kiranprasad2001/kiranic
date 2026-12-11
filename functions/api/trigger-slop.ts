// Cloudflare Pages Function: POST /api/trigger-slop
// (moved from src/pages/api/trigger-slop.ts when the site went fully static on Astro 7)

interface Env {
    GITHUB_PAT?: string;
    // Shared secret callers must send in the X-Trigger-Secret header.
    // If it is not set in the Pages project settings, the endpoint is disabled.
    TRIGGER_SECRET?: string;
}

// Constant-time comparison so the secret can't be guessed from response timing.
async function secretMatches(provided: string, expected: string): Promise<boolean> {
    const enc = new TextEncoder();
    const [a, b] = await Promise.all([
        crypto.subtle.digest('SHA-256', enc.encode(provided)),
        crypto.subtle.digest('SHA-256', enc.encode(expected)),
    ]);
    return crypto.subtle.timingSafeEqual(a, b);
}

// Strict rate limit: max 2 triggers per IP per minute
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_MAX = 2;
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

export const onRequestPost: PagesFunction<Env> = async (context) => {
    // Auth first: without the secret, behave as if the route doesn't exist.
    // The in-memory rate limiter below is per-isolate only, so it can't be the
    // only thing standing between the public and a workflow that spends tokens.
    const expectedSecret = context.env.TRIGGER_SECRET;
    const providedSecret = context.request.headers.get('X-Trigger-Secret') || '';
    if (!expectedSecret || !(await secretMatches(providedSecret, expectedSecret))) {
        return new Response('Not found', { status: 404 });
    }

    const clientAddress = context.request.headers.get('CF-Connecting-IP') || 'unknown';
    if (isRateLimited(clientAddress)) {
        return new Response(JSON.stringify({ error: "Too many requests. Please try again later." }), { status: 429 });
    }
    // Secret comes from the Cloudflare Pages project settings
    const GITHUB_PAT = context.env.GITHUB_PAT;

    const REPO_OWNER = 'kiranprasad2001';
    const REPO_NAME = 'kiranic';
    const WORKFLOW_ID = 'daily-slop.yml';

    if (!GITHUB_PAT) {
        return new Response(JSON.stringify({
            error: 'Server misconfiguration: Missing GITHUB_PAT. (Ensure it is added to Cloudflare Pages Settings)'
        }), { status: 500 });
    }

    try {
        const response = await fetch(
            `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/actions/workflows/${WORKFLOW_ID}/dispatches`,
            {
                method: 'POST',
                headers: {
                    'Accept': 'application/vnd.github.v3+json',
                    'Authorization': `Bearer ${GITHUB_PAT}`,
                    'User-Agent': 'kiranic-app',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    ref: 'main'
                })
            }
        );

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(`GitHub API failed: ${response.status} ${errorText}`);
        }

        return new Response(JSON.stringify({
            message: 'Workflow triggered successfully',
            status: 'success',
            // Return link to the generic actions tab since we can't easily get the specific ID without polling
            url: `https://github.com/${REPO_OWNER}/${REPO_NAME}/actions`
        }), { status: 200 });

    } catch (error: any) {
        console.error('Failed to trigger workflow:', error);
        return new Response(JSON.stringify({
            error: error.message || 'Failed to trigger workflow'
        }), { status: 500 });
    }
};
