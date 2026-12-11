import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import 'dotenv/config';
import { jsonrepair } from 'jsonrepair';
import { isGroundingUrl, resolveGroundingUrl, resolveLinksInText } from './resolve-links.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Configuration
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const CONTENT_DIR = path.join(__dirname, '../src/content/slop');
const ICONS = ["Bot", "Terminal", "Cpu", "Sparkles", "AlertTriangle", "Cloud", "Server", "Database", "Code"];

if (!GEMINI_API_KEY) {
    console.error("Error: GEMINI_API_KEY environment variable is not set.");
    process.exit(1);
}

// Recursively find recent headlines to avoid duplicates
function getRecentHeadlines(dir) {
    let results = [];
    if (!fs.existsSync(dir)) return [];

    const list = fs.readdirSync(dir);
    list.forEach(file => {
        file = path.join(dir, file);
        const stat = fs.statSync(file);
        if (stat && stat.isDirectory()) {
            results = results.concat(getRecentHeadlines(file));
        } else if (file.endsWith('.md')) {
            const content = fs.readFileSync(file, 'utf8');
            const match = content.match(/headline: "(.*)"/);
            if (match) results.push(match[1]);
        }
    });
    return results;
}

function slugify(text) {
    return text.toString().toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^\w\-]+/g, '')
        .replace(/\-\-+/g, '-')
        .replace(/^-+/, '')
        .replace(/-+$/, '')
        .substring(0, 80) // Cap slug length for sanity
        .replace(/-+$/, ''); // Don't leave a trailing hyphen after the cut
}

// Resolve the best available Gemini model at runtime.
// Respects GEMINI_MODEL env override; otherwise queries the models API and picks
// the highest-versioned stable flash model, falling back gracefully if unreachable.
async function resolveModel() {
    if (process.env.GEMINI_MODEL) return process.env.GEMINI_MODEL;
    const FALLBACK = 'gemini-2.5-flash';

    try {
        const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`
        );
        if (!res.ok) return FALLBACK;

        const { models = [] } = await res.json();

        // Score a model: higher = better. Prefers stable > preview, flash > pro, newer > older.
        function scoreModel(name) {
            const v = name.match(/gemini-(\d+)\.(\d+)/);
            if (!v) return -1;
            const version = parseInt(v[1]) * 100 + parseInt(v[2]); // e.g. "2.5" → 205
            const isFlash = name.includes('-flash');
            const isStable = !/-(preview|exp|experimental|it)\b/.test(name);
            return version * 10000 + (isStable ? 2000 : 0) + (isFlash ? 1000 : 0);
        }

        const best = models
            .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
            .map(m => m.name.replace('models/', ''))
            .filter(n => n.startsWith('gemini-'))
            .sort((a, b) => scoreModel(b) - scoreModel(a))[0];

        if (best) {
            console.log(`Resolved model: ${best}`);
            return best;
        }
    } catch {
        // Models API unreachable — proceed with fallback
    }

    console.log(`Using fallback model: ${FALLBACK}`);
    return FALLBACK;
}

// Ordered list of models to try. The first is the configured/resolved model;
// the rest are other flash models, so a 429 quota error on one model (free-tier
// quotas are per model) falls through to the next instead of failing the run.
async function resolveModelCandidates() {
    const STATIC_FALLBACKS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
    const candidates = [await resolveModel()];

    try {
        const res = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`
        );
        if (res.ok) {
            const { models = [] } = await res.json();
            const flash = models
                .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
                .map(m => m.name.replace('models/', ''))
                .filter(n => /^gemini-\d+\.\d+-flash/.test(n))
                .filter(n => !/-(preview|exp|experimental|it|tts|image|live|audio)\b/.test(n))
                .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
            candidates.push(...flash);
        }
    } catch {
        // Models API unreachable: static fallbacks below still apply
    }

    candidates.push(...STATIC_FALLBACKS);
    return [...new Set(candidates)];
}

// True for errors worth retrying on a different model: quota (429),
// model not available to this key (404), or still overloaded after retries (503).
function isModelLevelError(err) {
    return /API Error: (429|404|503)\b/.test(err?.message || '');
}

async function callGeminiAPI(prompt, recentHeadlines, model) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;

    const recentHeadlinesText = Array.isArray(recentHeadlines) ? recentHeadlines.slice(-15).join("\n") : "";

    const requestBody = {
        contents: [{
            parts: [{
                text: `${prompt}\n\nRecent headlines already covered (DO NOT repeat these topics):\n${recentHeadlinesText}`
            }]
        }],
        generationConfig: {
            temperature: 0.7,
            topK: 40,
            topP: 0.9,
            maxOutputTokens: 8192
        },
        tools: [{
            google_search: {}
        }]
    };

    const MAX_RETRIES = 5;
    let response;
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(requestBody)
        });

        if (response.ok) break;

        if (response.status === 503 && attempt < MAX_RETRIES) {
            const delay = Math.min(2 ** attempt * 1000, 30000); // 2s, 4s, 8s, 16s, 30s
            console.warn(`Attempt ${attempt}/${MAX_RETRIES} got 503. Retrying in ${delay / 1000}s...`);
            await new Promise(r => setTimeout(r, delay));
            continue;
        }

        const errorText = await response.text();
        throw new Error(`API Error: ${response.status} ${response.statusText} - ${errorText}`);
    }

    const data = await response.json();

    try {
        // Find the text part in the response (may be among multiple parts with grounding data)
        const parts = data.candidates[0].content.parts;
        const textPart = parts.find(p => p.text);
        if (!textPart) throw new Error("No text part in response");

        let text = textPart.text.trim();
        // Strip markdown code fences if the model wraps JSON in ```json ... ```
        // Use greedy match so content containing backticks doesn't break the outer fence match
        const fenceMatch = text.match(/^```(?:json)?\s*([\s\S]*)```\s*$/);
        if (fenceMatch) text = fenceMatch[1].trim();
        // Extract the JSON object by finding the outermost braces, handles any surrounding text
        const jsonStart = text.indexOf('{');
        const jsonEnd = text.lastIndexOf('}');
        if (jsonStart !== -1 && jsonEnd > jsonStart) text = text.slice(jsonStart, jsonEnd + 1);

        try {
            return JSON.parse(text);
        } catch {
            // Gemini sometimes returns JSON with unescaped quotes or other LLM artifacts;
            // jsonrepair fixes the most common cases before we try again.
            return JSON.parse(jsonrepair(text));
        }
    } catch (e) {
        console.error("Full API Response:", JSON.stringify(data, null, 2));
        throw new Error(`Failed to parse response: ${e.message}`);
    }
}

async function main() {
    try {
        console.log("Reading existing content to avoid duplicates...");
        const recentHeadlines = getRecentHeadlines(CONTENT_DIR);
        console.log(`Found ${recentHeadlines.length} existing articles.`);

        const models = await resolveModelCandidates();
        console.log(`Model candidates: ${models.join(', ')}`);

        console.log("Generating this week's AI & Tech digest...");
        const prompt = `
            You are a tech journalist writing a weekly digest called "Signals from the Latent Space" 
            for a developer-focused audience. Your job is to research and summarize the most important 
            AI, machine learning, and tech developments from the past 7 days.

            Use web search to find REAL, current stories. Do NOT fabricate or invent news.

            Generate a single digest article that covers 5-7 of the most significant stories of the week. 
            The article should be:

            FORMAT:
            - A compelling headline that captures the week's theme (e.g., "OpenAI Ships GPT-5, 
              Google Responds with Gemini Ultra 2" or "Open Source LLMs Hit New Benchmarks 
              as Regulation Debate Heats Up")
            - A concise summary (2-3 sentences) for the email digest preview
            - Markdown-formatted body with:
                - Each story as a ## subheading
                - 2-3 paragraph summary per story explaining what happened and why it matters
                - A "**Why it matters:**" callout for each story
                - A final "## The Bottom Line" section with a 2-3 sentence synthesis

            TONE:
            - Professional but approachable — like a smart colleague explaining the news
            - Opinionated where appropriate — don't just summarize, analyze
            - Concise — respect the reader's time, aim for 900-1300 words total
            - Use concrete details: numbers, names, dates

            CONTENT SCOPE:
            - Primary: AI/ML, LLMs, foundation models, AI regulation, AI products
            - Secondary: Cloud infrastructure, developer tools, open source, startups
            - Avoid: Crypto, gaming, consumer electronics (unless AI-related)

            TAGS: Use 3-5 specific topic tags (e.g., "LLMs", "OpenAI", "Open Source", "Regulation")

            SOURCES: Include the title and URL for each story's primary source. These should be 
            real, working URLs from reputable tech publications (TechCrunch, The Verge, Ars Technica, 
            VentureBeat, Hacker News, official blog posts, arXiv papers, etc.).

            ICON: Choose the most fitting icon for the digest's primary theme:
            - Bot: AI/chatbot news
            - Cpu: Hardware/chips/compute
            - Cloud: Cloud/infrastructure
            - Database: Data/training data
            - Terminal: Developer tools/coding
            - Code: Open source/programming
            - Sparkles: Product launches/new features
            - AlertTriangle: Security/regulation/warnings
            - Server: Infrastructure/scaling

            IMPORTANT: You MUST respond with ONLY a valid JSON object (no extra text, no markdown fences).
            Use this exact structure:
            {
                "headline": "Your headline here",
                "summary": "2-3 sentence summary",
                "content": "Full markdown body",
                "tags": ["Tag1", "Tag2"],
                "icon": "Bot",
                "sources": [{"title": "Source Title", "url": "https://..."}]
            }
        `;

        let newItem;
        let lastError;
        for (const model of models) {
            try {
                console.log(`Trying model: ${model}`);
                newItem = await callGeminiAPI(prompt, recentHeadlines, model);
                console.log(`Generated with model: ${model}`);
                break;
            } catch (err) {
                lastError = err;
                if (!isModelLevelError(err)) throw err;
                console.warn(`Model ${model} unavailable (${err.message.slice(0, 80)}...). Trying next.`);
            }
        }
        if (!newItem) throw lastError || new Error('No model candidates available');

        // Metadata
        const date = new Date();
        const dateStr = date.toISOString().split('T')[0];
        const year = date.getFullYear().toString();
        const month = (date.getMonth() + 1).toString().padStart(2, '0');

        // Validate icon
        if (!ICONS.includes(newItem.icon)) {
            newItem.icon = "Sparkles";
        }

        // Ensure tags is always a string array (JSON.stringify(undefined) writes literal "undefined")
        if (!Array.isArray(newItem.tags)) {
            newItem.tags = newItem.tags ? [String(newItem.tags)] : [];
        }

        // Ensure sources array exists
        if (!Array.isArray(newItem.sources)) {
            newItem.sources = [];
        }

        // Replace short-lived Gemini grounding redirects with the real article URLs
        for (const source of newItem.sources) {
            if (isGroundingUrl(source.url)) {
                const real = await resolveGroundingUrl(source.url);
                if (real) source.url = real;
            }
        }
        if (typeof newItem.content === 'string') {
            newItem.content = (await resolveLinksInText(newItem.content)).text;
        }

        console.log("Digest Generated:", newItem.headline);
        console.log(`  Stories: ${newItem.tags?.join(', ')}`);
        console.log(`  Sources: ${newItem.sources.length} linked`);

        // Directory Structure: src/content/slop/[Year]/[Month]/
        const targetDir = path.join(CONTENT_DIR, year, month);
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
        }

        const slug = slugify(newItem.headline);
        const filePath = path.join(targetDir, `${slug}.md`);

        // Escape double quotes in summary/headline for YAML
        const safeHeadline = newItem.headline.replace(/"/g, '\\"');
        const safeSummary = newItem.summary.replace(/"/g, '\\"');

        // Build sources section to append to content
        let sourcesSection = '';
        if (newItem.sources.length > 0) {
            sourcesSection = '\n\n---\n\n## 📎 Sources\n\n';
            sourcesSection += newItem.sources.map(s => `- [${s.title}](${s.url})`).join('\n');
        }

        const fileContent = `---
headline: "${safeHeadline}"
date: "${dateStr}"
summary: "${safeSummary}"
tags: ${JSON.stringify(newItem.tags)}
icon: "${newItem.icon}"
---

${newItem.content}${sourcesSection}
`;

        fs.writeFileSync(filePath, fileContent);
        console.log(`Success! Digest generated at: ${filePath}`);

        // Hand the file and headline to the workflow so it can title the review PR
        if (process.env.GITHUB_OUTPUT) {
            const relPath = path.relative(process.cwd(), filePath);
            const oneLine = String(newItem.headline).replace(/[\r\n]+/g, ' ');
            fs.appendFileSync(process.env.GITHUB_OUTPUT, `file=${relPath}\nheadline=${oneLine}\n`);
        }

    } catch (error) {
        console.error("Failed to generate digest:", error);
        process.exit(1);
    }
}

main();
