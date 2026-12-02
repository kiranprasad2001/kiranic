import { defineConfig } from 'astro/config';
import react from '@astrojs/react';

import sitemap from '@astrojs/sitemap';

// The page template already renders the article title as the only <h1>.
// Some generated articles start sections with "# ...", so demote any <h1>
// inside markdown content to <h2> (and shift deeper levels to match).
function rehypeDemoteH1() {
  return (tree) => {
    let hasH1 = false;
    const find = (node) => {
      if (node.type === 'element' && node.tagName === 'h1') hasH1 = true;
      (node.children || []).forEach(find);
    };
    find(tree);
    if (!hasH1) return;
    const shift = (node) => {
      if (node.type === 'element' && /^h[1-5]$/.test(node.tagName)) {
        node.tagName = 'h' + (Number(node.tagName[1]) + 1);
      }
      (node.children || []).forEach(shift);
    };
    shift(tree);
  };
}

// https://astro.build/config
export default defineConfig({
  site: 'https://kiranic.com',
  markdown: {
    rehypePlugins: [rehypeDemoteH1],
  },
  integrations: [react(), sitemap()],
  // Fully static. The server routes (subscribe, unsubscribe, confirm,
  // trigger-slop) live in /functions as Cloudflare Pages Functions, because
  // @astrojs/cloudflare v13+ no longer supports Pages.
  output: 'static',
});