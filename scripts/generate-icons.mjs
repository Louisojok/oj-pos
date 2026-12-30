// Generates the PWA icons and favicon from a single vector design (no fonts required).
// Usage: npm run icons
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconsDir = path.join(root, 'public', 'icons');
const publicDir = path.join(root, 'public');

const mark = `
  <g>
    <circle cx="192" cy="256" r="43" fill="none" stroke="#ffffff" stroke-width="24"/>
    <path d="M 324 202 L 324 262 A 35 35 0 0 1 254 262" fill="none" stroke="#ffffff" stroke-width="24" stroke-linecap="round"/>
  </g>`;

function svg({ rounded = true, maskable = false } = {}) {
  const bg = rounded
    ? `<rect width="512" height="512" rx="112" fill="url(#bg)"/>`
    : `<rect width="512" height="512" fill="url(#bg)"/>`;
  const content = `
    <circle cx="420" cy="96" r="150" fill="#3474ef" opacity="0.24"/>
    <circle cx="70" cy="450" r="130" fill="#10b981" opacity="0.12"/>
    <rect x="96" y="140" width="320" height="232" rx="60" fill="url(#accent)"/>
    <rect x="96" y="140" width="320" height="232" rx="60" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="3"/>
    ${mark}
    <rect x="156" y="404" width="200" height="14" rx="7" fill="#8db7fd"/>
    <rect x="204" y="434" width="104" height="10" rx="5" fill="#9fafd0" opacity="0.8"/>`;
  const wrapped = maskable ? `<g transform="translate(256 256) scale(0.74) translate(-256 -256)">${content}</g>` : content;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#16233f"/>
      <stop offset="1" stop-color="#0b1220"/>
    </linearGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#5a94f8"/>
      <stop offset="1" stop-color="#1f59d8"/>
    </linearGradient>
  </defs>
  ${bg}
  ${wrapped}
</svg>`;
}

async function main() {
  await mkdir(iconsDir, { recursive: true });
  const standard = svg({ rounded: true });
  const maskable = svg({ rounded: false, maskable: true });

  await writeFile(path.join(publicDir, 'favicon.svg'), standard, 'utf8');
  await sharp(Buffer.from(standard)).resize(192, 192).png().toFile(path.join(iconsDir, 'icon-192.png'));
  await sharp(Buffer.from(standard)).resize(512, 512).png().toFile(path.join(iconsDir, 'icon-512.png'));
  await sharp(Buffer.from(maskable)).resize(512, 512).png().toFile(path.join(iconsDir, 'maskable-512.png'));
  await sharp(Buffer.from(standard)).resize(180, 180).png().toFile(path.join(iconsDir, 'apple-touch-icon.png'));
  console.log('Generated public/favicon.svg and icons in public/icons (192, 512, maskable-512, apple-touch-icon).');
}

main().catch((err) => {
  console.error('Icon generation failed:', err);
  process.exit(1);
});
