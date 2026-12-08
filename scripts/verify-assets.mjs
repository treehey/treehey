#!/usr/bin/env node
/**
 * Verifies generated profile SVGs and README references.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKS } from '../config/profile.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const README_PATH = path.join(ROOT_DIR, 'README.md');

const CJK_REGEX = /[\u3400-\u9FFF\uF900-\uFAFF]/;
const BAD_TOKEN_REGEX = /\b(undefined|NaN)\b/;

const expectedFiles = [
  'hero.svg',
  'telemetry.svg',
  ...WORKS.map((w) => `work-${w.id}-${w.slug}.svg`),
];
const expectedSet = new Set(expectedFiles);

const errors = [];

// 1. Validate expected SVGs and ensure no orphaned SVG files remain
for (const file of expectedFiles) {
  const fullPath = path.join(ASSETS_DIR, file);
  if (!fs.existsSync(fullPath)) {
    errors.push(`Missing expected asset: assets/${file}`);
    continue;
  }

  const content = fs.readFileSync(fullPath, 'utf8').trim();
  if (!content.startsWith('<svg ') || !content.endsWith('</svg>')) {
    errors.push(`Malformed SVG wrapper: assets/${file}`);
  }
  if (!/viewBox="0 0 \d+ \d+"/.test(content)) {
    errors.push(`Missing valid viewBox: assets/${file}`);
  }
  if (BAD_TOKEN_REGEX.test(content)) {
    errors.push(`Unexpected undefined/NaN token in assets/${file}`);
  }
  if (CJK_REGEX.test(content)) {
    errors.push(`Unexpected non-English CJK characters in assets/${file}`);
  }
}

if (fs.existsSync(ASSETS_DIR)) {
  for (const actual of fs.readdirSync(ASSETS_DIR)) {
    if (actual.endsWith('.svg') && !expectedSet.has(actual)) {
      errors.push(`Unexpected orphan SVG in assets/: ${actual}`);
    }
  }
}

// 2. Validate README.md references and English-only consistency
if (!fs.existsSync(README_PATH)) {
  errors.push('Missing README.md');
} else {
  const readme = fs.readFileSync(README_PATH, 'utf8');
  if (CJK_REGEX.test(readme)) {
    errors.push('Unexpected non-English CJK characters in README.md');
  }

  const refMatches = [...readme.matchAll(/src="\.\/assets\/([^"]+)"/g)];
  if (refMatches.length === 0) {
    errors.push('No local ./assets/*.svg references found in README.md');
  }
  for (const match of refMatches) {
    const target = path.join(ASSETS_DIR, match[1]);
    if (!fs.existsSync(target)) {
      errors.push(`Broken asset reference in README.md: ./assets/${match[1]}`);
    }
  }
}

if (errors.length > 0) {
  console.error('[verify-assets] Verification failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`[verify-assets] All ${expectedFiles.length} SVG assets and README.md references verified.`);
