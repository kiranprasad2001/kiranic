// Gemini's google_search grounding returns short-lived redirect URLs
// (vertexaisearch.cloud.google.com/grounding-api-redirect/...). They stop
// working after a while, so we follow the redirect once and store the real
// article URL instead.
//
// Used by generate-slop.js for new articles. Can also be run directly to
// rewrite links in existing articles:
//   node scripts/resolve-links.js            (rewrite files)
//   node scripts/resolve-links.js --dry-run  (report only)

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const GROUNDING_RE = /https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\/[A-Za-z0-9_\-=]+/g;

export function isGroundingUrl(url) {
    return typeof url === 'string' && url.startsWith('https://vertexaisearch.cloud.google.com/grounding-api-redirect/');
}

// Returns the final URL, or null if the redirect could not be resolved.
export async function resolveGroundingUrl(url, { maxHops = 5, timeoutMs = 10000 } = {}) {
    let current = url;
    for (let hop = 0; hop < maxHops; hop++) {
        let res;
        try {
            res = await fetch(current, {
                method: 'GET',
                redirect: 'manual',
                signal: AbortSignal.timeout(timeoutMs),
                headers: { 'User-Agent': 'kiranic-link-resolver' },
            });
        } catch {
            return null;
        }
        const location = res.headers.get('location');
        if (res.status >= 300 && res.status < 400 && location) {
            current = new URL(location, current).toString();
            if (!isGroundingUrl(current)) return current;
            continue;
        }
        return isGroundingUrl(current) ? null : current;
    }
    return null;
}

// Resolves every grounding URL in a block of text. Unresolvable links are left as-is.
export async function resolveLinksInText(text) {
    const urls = [...new Set(text.match(GROUNDING_RE) || [])];
    let resolved = 0;
    for (const url of urls) {
        const real = await resolveGroundingUrl(url);
        if (real) {
            text = text.split(url).join(real);
            resolved++;
        }
    }
    return { text, found: urls.length, resolved };
}

async function main() {
    const dryRun = process.argv.includes('--dry-run');
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const contentDir = path.join(__dirname, '../src/content/slop');

    const files = [];
    (function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.md')) files.push(full);
        }
    })(contentDir);

    let totalFound = 0, totalResolved = 0;
    for (const file of files) {
        const original = fs.readFileSync(file, 'utf-8');
        if (!GROUNDING_RE.test(original)) continue;
        GROUNDING_RE.lastIndex = 0;
        const { text, found, resolved } = await resolveLinksInText(original);
        totalFound += found;
        totalResolved += resolved;
        console.log(`${path.relative(contentDir, file)}: ${resolved}/${found} resolved`);
        if (!dryRun && text !== original) fs.writeFileSync(file, text);
    }
    console.log(`\nDone. ${totalResolved}/${totalFound} grounding links resolved${dryRun ? ' (dry run, no files changed)' : ''}.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
