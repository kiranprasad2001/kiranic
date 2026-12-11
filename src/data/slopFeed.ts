// Shared loader for the AI Slop listing pages (/ai-slop and /ai-slop/page/N).
import { getCollection } from 'astro:content';
import { Bot, Terminal, Cpu, Sparkles, AlertTriangle } from 'lucide-react';

export const SLOP_PAGE_SIZE = 24;

const IconMap: Record<string, any> = {
    Bot, Terminal, Cpu, Sparkles, AlertTriangle
};

export async function getSortedSlop() {
    const allSlop = await getCollection('slop');
    return allSlop.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf()).map(entry => ({
        ...entry.data,
        slug: entry.id,
        icon: IconMap[entry.data.icon] || Bot
    }));
}

export function slopPageCount(total: number) {
    return Math.max(1, Math.ceil(total / SLOP_PAGE_SIZE));
}

export function slopPageHref(page: number) {
    return page <= 1 ? '/ai-slop' : `/ai-slop/page/${page}`;
}
