import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = process.cwd();
const encoded = readFileSync(resolve(root, 'assets/darxchat-logo.webp.b64'), 'utf8').trim();
const output = resolve(root, 'public/darxchat-logo.webp');
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, Buffer.from(encoded, 'base64'));
