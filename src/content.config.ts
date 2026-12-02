import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const slopCollection = defineCollection({
    loader: glob({ pattern: '**/*.md', base: './src/content/slop' }),
    schema: z.object({
        headline: z.string(),
        summary: z.string(),
        date: z.coerce.date(),
        tags: z.union([z.array(z.string()), z.string()]).transform(v => Array.isArray(v) ? v : (v === 'undefined' ? [] : [v])),
        icon: z.string().optional(),
    })
});

const resumeCollection = defineCollection({
    // Body will be the Professional Summary
    loader: glob({ pattern: '**/*.md', base: './src/content/resume' }),
    schema: z.object({
        name: z.string(),
        title: z.string(),
        email: z.string(),
        location: z.string(),
        linkedin: z.string(),
        skills: z.array(z.object({
            category: z.string(),
            items: z.array(z.string())
        })),
        experience: z.array(z.object({
            title: z.string(),
            slug: z.string(),
            description: z.string(),
            details: z.array(z.string()),
            tags: z.array(z.string()),
            year: z.string(),
            technologies: z.array(z.string())
        })),
        education: z.array(z.object({
            institution: z.string(),
            year: z.string(),
            degree: z.string()
        }))
    })
});

export const collections = {
    'slop': slopCollection,
    'resume': resumeCollection
};
