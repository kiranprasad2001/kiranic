// Cloudflare Pages Function: POST /api/unsubscribe
// Called by the button on /unsubscribe. Removal only happens on POST, so mail
// scanners that pre-open links (e.g. Outlook Safe Links) can't unsubscribe
// people by accident.

interface Env {
    DB: D1Database;
}

const json = (body: object, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
    let token: string | undefined;
    try {
        const form = await request.formData();
        token = form.get('token')?.toString();
    } catch {
        // no form body
    }

    if (!token) {
        return json({ status: 'error', message: 'Missing unsubscribe token.' }, 400);
    }

    try {
        if (!env.DB) {
            throw new Error("Database binding 'DB' is missing");
        }

        const { results } = await env.DB.prepare("SELECT email FROM subscribers WHERE token = ?").bind(token).all();

        if (results.length > 0) {
            await env.DB.prepare("DELETE FROM subscribers WHERE token = ?").bind(token).run();
            return json({ status: 'success', message: 'You have been successfully unsubscribed. No more slop for you.' });
        }
        return json({ status: 'error', message: 'This unsubscribe link is invalid or has already been used.' }, 404);
    } catch (e) {
        console.error('Unsubscribe error:', e);
        return json({ status: 'error', message: 'Something went wrong on our side. Please try again later.' }, 500);
    }
};
