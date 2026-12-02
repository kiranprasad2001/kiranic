// Cloudflare Pages Function: POST /api/confirm
// Double opt-in. Called by the button on /confirm. Confirmation only happens on
// POST, so mail scanners that pre-open links can't confirm on someone's behalf.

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
        return json({ status: 'error', message: 'Missing confirmation token.' }, 400);
    }

    try {
        if (!env.DB) {
            throw new Error("Database binding 'DB' is missing");
        }

        const { results } = await env.DB.prepare("SELECT email FROM subscribers WHERE token = ?").bind(token).all();

        if (results.length > 0) {
            await env.DB.prepare("UPDATE subscribers SET confirmed = 1 WHERE token = ?").bind(token).run();
            return json({ status: 'success', message: "You're in. The slop arrives every Monday." });
        }
        return json({ status: 'error', message: 'This confirmation link is invalid. Try subscribing again.' }, 404);
    } catch (e) {
        console.error('Confirm error:', e);
        return json({ status: 'error', message: 'Something went wrong on our side. Please try again later.' }, 500);
    }
};
