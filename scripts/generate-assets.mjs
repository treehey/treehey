#!/usr/bin/env node
/**
 * Tree_Hey GitHub Profile SVG Generator (Warm-Paper Field Notebook Edition)
 *
 * Zero external dependencies (requires Node.js 22+ native fetch).
 * - In GitHub Actions: uses GITHUB_TOKEN (GraphQL + REST) for exact telemetry.
 * - Locally without a token: falls back cleanly to data/telemetry-cache.json
 *   when rate-limited or invoked with `--offline`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PALETTE, PROFILE, SECTIONS, WORKS } from '../config/profile.mjs';
import { SLOTH_PATHS } from './sloth-paths.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT_DIR, 'assets');
const CACHE_PATH = path.join(ROOT_DIR, 'data', 'telemetry-cache.json');

const USERNAME = PROFILE.username;
const TOKEN = process.env.GITHUB_TOKEN || '';
const OFFLINE = process.argv.includes('--offline');
const STRICT_LIVE = process.env.STRICT_LIVE === 'true';

const FONT_DISPLAY = "'Helvetica Neue', 'SF Pro Display', 'Segoe UI', Arial, sans-serif";
const FONT_BODY = "'Helvetica Neue', 'SF Pro Text', -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif";
const FONT_SERIF = "Georgia, 'Times New Roman', serif";
const FONT_MONO = "'SF Mono', 'JetBrains Mono', 'Cascadia Code', ui-monospace, Menlo, Consolas, monospace";

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getTodayUtc() {
  const now = new Date();
  return `${now.getUTCFullYear()}.${String(now.getUTCMonth() + 1).padStart(2, '0')}.${String(now.getUTCDate()).padStart(2, '0')}`;
}

function readCache() {
  if (!fs.existsSync(CACHE_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeCache(stats) {
  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(CACHE_PATH, `${JSON.stringify(stats, null, 2)}\n`, 'utf8');
}

// ============================================================================
// 1. Live GitHub Data Fetching with Graceful Cache Fallback
// ============================================================================
async function fetchJson(url, options = {}) {
  const headers = {
    'User-Agent': 'treehey-profile-generator',
    Accept: 'application/vnd.github+json',
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchPublicCalendar() {
  const calRes = await fetch(`https://github.com/users/${USERNAME}/contributions`, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!calRes.ok) {
    throw new Error(`HTTP ${calRes.status} for public contributions calendar`);
  }
  const html = await calRes.text();
  const totalMatch = html.match(/([\d,]+)\s+contributions\s+in\s+the\s+last\s+year/);
  const yearContributions = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : 0;

  const dayMatches = [...html.matchAll(/data-date="(\d{4}-\d{2}-\d{2})"[^>]*data-level="(\d)"/g)];
  const days = dayMatches
    .map((m) => ({ date: m[1], level: Number(m[2]) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const activeDays = days.filter((d) => d.level > 0).length;

  const recent182 = days.slice(-182);
  const weights = [0, 1, 3, 6, 10];
  const weeklySeries = [];
  for (let i = 0; i < recent182.length; i += 7) {
    const chunk = recent182.slice(i, i + 7);
    const val = chunk.reduce((s, d) => s + (weights[d.level] || 0), 0);
    weeklySeries.push({
      start: chunk[0]?.date || '',
      value: val,
    });
  }

  return { yearContributions, activeDays, weeklySeries };
}

function normalizeSeries(series) {
  const normalized = Array.isArray(series) ? [...series] : [];
  while (normalized.length < 26) {
    normalized.unshift({ start: '', value: 0 });
  }
  return normalized.slice(-26);
}

async function fetchLiveStats() {
  const syncedDate = getTodayUtc();

  const [user, repos] = await Promise.all([
    fetchJson(`https://api.github.com/users/${USERNAME}`),
    fetchJson(`https://api.github.com/users/${USERNAME}/repos?per_page=100&sort=pushed`),
  ]);

  const ownRepos = repos.filter((r) => !r.fork);
  const totalStars = ownRepos.reduce((sum, r) => sum + (r.stargazers_count || 0), 0);
  const repoStars = Object.fromEntries(repos.map((r) => [r.name, r.stargazers_count || 0]));

  const latestActiveRepo =
    ownRepos.find((r) => r.name.toLowerCase() !== USERNAME.toLowerCase()) || ownRepos[0];

  const langBytes = new Map();
  await Promise.all(
    ownRepos.map(async (r) => {
      try {
        const data = await fetchJson(r.languages_url);
        for (const [lang, bytes] of Object.entries(data)) {
          const key = lang === 'HTML' || lang === 'CSS' ? 'HTML / CSS' : lang;
          langBytes.set(key, (langBytes.get(key) || 0) + bytes);
        }
      } catch {
        // Skip single-repo failures without breaking the full run
      }
    })
  );

  const externalStars = {};
  for (const w of WORKS) {
    if (w.externalRepo) {
      try {
        const ext = await fetchJson(`https://api.github.com/repos/${w.externalRepo}`);
        externalStars[w.externalRepo] = ext.stargazers_count || 0;
      } catch {
        // Ignore external query errors
      }
    }
  }

  const totalBytes = [...langBytes.values()].reduce((a, b) => a + b, 0) || 1;
  const languages = [...langBytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, bytes]) => ({
      name,
      bytes,
      pct: Math.round((bytes / totalBytes) * 1000) / 10,
    }));

  let yearContributions = 0;
  let activeDays = 0;
  let weeklySeries = [];

  if (TOKEN) {
    try {
      const gqlRes = await fetchJson('https://api.github.com/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `
            query($login: String!) {
              user(login: $login) {
                contributionsCollection {
                  contributionCalendar {
                    totalContributions
                    weeks {
                      contributionDays {
                        date
                        contributionCount
                      }
                    }
                  }
                }
              }
            }
          `,
          variables: { login: USERNAME },
        }),
      });
      const cal = gqlRes?.data?.user?.contributionsCollection?.contributionCalendar;
      if (cal) {
        yearContributions = cal.totalContributions;
        const allDays = cal.weeks.flatMap((w) => w.contributionDays);
        activeDays = allDays.filter((d) => d.contributionCount > 0).length;
        const last26 = cal.weeks.slice(-26);
        weeklySeries = last26.map((w) => ({
          start: w.contributionDays[0]?.date || '',
          value: w.contributionDays.reduce((s, d) => s + d.contributionCount, 0),
        }));
      }
    } catch (err) {
      console.warn('[generate-assets] GraphQL fallback:', err.message);
    }
  }

  if (weeklySeries.length === 0) {
    const cal = await fetchPublicCalendar();
    yearContributions = cal.yearContributions;
    activeDays = cal.activeDays;
    weeklySeries = cal.weeklySeries;
  }

  const stats = {
    syncedDate,
    publicRepos: user.public_repos ?? ownRepos.length,
    followers: user.followers ?? 0,
    totalStars,
    yearContributions,
    activeDays,
    latestRepoName: latestActiveRepo?.name || 'SlothSpace',
    languages,
    repoStars,
    externalStars,
    weeklySeries: normalizeSeries(weeklySeries),
  };

  writeCache(stats);
  return stats;
}

async function resolveGitHubStats() {
  const cached = readCache();

  if (OFFLINE) {
    if (!cached) {
      throw new Error('Offline mode requested, but data/telemetry-cache.json does not exist.');
    }
    console.log('[generate-assets] Using offline snapshot from data/telemetry-cache.json');
    return { ...cached, weeklySeries: normalizeSeries(cached.weeklySeries) };
  }

  try {
    return await fetchLiveStats();
  } catch (err) {
    if (STRICT_LIVE || !cached) {
      throw err;
    }
    console.warn(`[generate-assets] Live API unavailable (${err.message}); falling back to cached snapshot.`);
    const merged = { ...cached };
    // Even if REST API is rate-limited, the public calendar HTML has no API quota limit
    if (!Array.isArray(merged.weeklySeries) || merged.weeklySeries.length < 26) {
      try {
        const cal = await fetchPublicCalendar();
        merged.yearContributions = cal.yearContributions || merged.yearContributions;
        merged.activeDays = cal.activeDays || merged.activeDays;
        merged.weeklySeries = normalizeSeries(cal.weeklySeries);
        merged.syncedDate = getTodayUtc();
        writeCache(merged);
      } catch {
        merged.weeklySeries = normalizeSeries(merged.weeklySeries);
      }
    }
    return merged;
  }
}

// ============================================================================
// 2. SVG Renderers
// ============================================================================

/**
 * Hero Field Notebook Poster (880 x 336)
 */
function renderHeroSvg() {
  const t = PALETTE;
  const p = PROFILE;

  const slothPencilMarkup = SLOTH_PATHS.map((pathObj) => {
    return `      <path d="${pathObj.d}" transform="${pathObj.transform}" fill="none" stroke="${t.inkMuted}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity="0.16" />`;
  }).join('\n');

  const slothInkMarkup = SLOTH_PATHS.map((pathObj, idx) => {
    const begin = (0.1 + idx * 0.2).toFixed(2);
    const dur = idx < 2 ? '1.8s' : '0.9s';
    const strokeW = idx >= 3 ? '3.8' : '3.2';
    return `      <path d="${pathObj.d}" transform="${pathObj.transform}" fill="none" stroke="${t.ink}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" pathLength="100" stroke-dasharray="102" stroke-dashoffset="0">
        <animate attributeName="stroke-dashoffset" from="102" to="0" dur="${dur}" begin="${begin}s" fill="freeze" calcMode="spline" keySplines="0.22 1 0.36 1" keyTimes="0;1" />
      </path>`;
  }).join('\n');

  const pillarPositions = [38, 166, 290, 414];
  const pillarsMarkup = p.pillars
    .map((item, i) => {
      const x = pillarPositions[i] ?? 38 + i * 124;
      return `      <text x="${x}" y="277" fill="${t.accent}" font-weight="700">${esc(item.num)}</text>
      <text x="${x + 18}" y="277" fill="${t.inkSecondary}" letter-spacing="0.8">${esc(item.label)}</text>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="880" height="336" viewBox="0 0 880 336" role="img" aria-label="TREE_HEY Field Notebook">
  <defs>
    <radialGradient id="paperHalo" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${t.slothBgCircle}" stop-opacity="0.98" />
      <stop offset="78%" stop-color="${t.slothBgCircle}" stop-opacity="0.42" />
      <stop offset="100%" stop-color="${t.slothBgCircle}" stop-opacity="0" />
    </radialGradient>
    <pattern id="dotGrid" width="20" height="20" patternUnits="userSpaceOnUse">
      <circle cx="10" cy="10" r="0.75" fill="${t.dot}" opacity="0.52" />
    </pattern>
  </defs>

  <!-- Warm paper sheet -->
  <rect x="0.5" y="0.5" width="879" height="335" rx="6" fill="${t.bg}" stroke="${t.border}" />
  <rect x="1" y="39" width="566" height="256" fill="url(#dotGrid)" />
  <rect x="568" y="39" width="311" height="256" fill="${t.bgSubtle}" opacity="0.58" />

  <!-- Editorial hairlines -->
  <line x1="1" y1="38" x2="879" y2="38" stroke="${t.hairline}" stroke-width="1" />
  <line x1="1" y1="296" x2="879" y2="296" stroke="${t.hairline}" stroke-width="1" />
  <line x1="568" y1="38" x2="568" y2="296" stroke="${t.hairline}" stroke-width="1" />

  <!-- Corner crop marks -->
  <g stroke="${t.inkMuted}" stroke-width="0.9" opacity="0.6">
    <path d="M10 16 L10 10 L16 10" fill="none" />
    <path d="M864 10 L870 10 L870 16" fill="none" />
    <path d="M10 320 L10 326 L16 326" fill="none" />
    <path d="M864 326 L870 326 L870 320" fill="none" />
  </g>

  <!-- Top metadata bar -->
  <text x="28" y="23" font-family="${FONT_MONO}" font-size="10" letter-spacing="1.8" fill="${t.inkMuted}">${esc(p.edition)}</text>
  <text x="440" y="23" text-anchor="middle" font-family="${FONT_MONO}" font-size="10" letter-spacing="2.2" fill="${t.inkSecondary}">${esc(p.archiveTag)}</text>
  <circle cx="700" cy="19.5" r="3.2" fill="${t.moss}">
    <animate attributeName="opacity" values="1;0.35;1" dur="3.2s" repeatCount="indefinite" />
  </circle>
  <text x="852" y="23" text-anchor="end" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.2" fill="${t.inkMuted}">${esc(p.statusLabel)}</text>

  <!-- Left editorial column -->
  <g>
    <rect x="38" y="64" width="7" height="7" fill="${t.accent}" />
    <text x="54" y="71.5" font-family="${FONT_MONO}" font-size="10.5" letter-spacing="1.8" fill="${t.inkSecondary}">${esc(p.eyebrow)}</text>
    <text x="34" y="148" font-family="${FONT_DISPLAY}" font-size="68" font-weight="800" letter-spacing="-2.5" fill="${t.ink}">${esc(p.displayName)}</text>
  </g>

  <!-- Vermilion rubber stamp (SLOTH / VOL. 04) -->
  <g transform="translate(396, 94) rotate(-6)" opacity="0.95">
    <animate attributeName="opacity" from="0.25" to="0.95" dur="0.7s" begin="0.3s" fill="freeze" />
    <rect x="0" y="0" width="90" height="46" rx="3" fill="${t.accent}" fill-opacity="0.07" stroke="${t.accent}" stroke-width="1.6" />
    <rect x="3.5" y="3.5" width="83" height="39" rx="1.5" fill="none" stroke="${t.accent}" stroke-width="0.7" opacity="0.78" />
    <text x="45" y="22.5" text-anchor="middle" font-family="${FONT_MONO}" font-size="13.5" font-weight="700" letter-spacing="2.4" fill="${t.accent}">${esc(p.stamp.top)}</text>
    <line x1="16" y1="27.5" x2="74" y2="27.5" stroke="${t.accent}" stroke-width="0.7" opacity="0.55" />
    <text x="45" y="37.5" text-anchor="middle" font-family="${FONT_MONO}" font-size="8" font-weight="700" letter-spacing="1.8" fill="${t.accent}" opacity="0.88">${esc(p.stamp.bottom)}</text>
  </g>

  <!-- Editorial manifesto -->
  <g>
    <text x="38" y="186" font-family="${FONT_SERIF}" font-size="21" font-style="italic" fill="${t.ink}">${esc(p.mottoPrefix)}<tspan fill="${t.accent}">${esc(p.mottoAccent)}</tspan></text>
    <text x="38" y="216" font-family="${FONT_BODY}" font-size="13.2" font-weight="500" fill="${t.inkSecondary}">${esc(p.headline)}</text>
    <text x="38" y="238" font-family="${FONT_BODY}" font-size="11.5" letter-spacing="0.1" fill="${t.inkMuted}">${esc(p.subheadline)}</text>

    <line x1="38" y1="257" x2="532" y2="257" stroke="${t.border}" stroke-width="1" stroke-dasharray="2 3" />
    <g font-family="${FONT_MONO}" font-size="10">
${pillarsMarkup}
    </g>
  </g>

  <!-- Right specimen plate -->
  <text x="588" y="60" font-family="${FONT_MONO}" font-size="9" letter-spacing="1.4" fill="${t.inkMuted}">${esc(p.specimen.tag)}</text>
  <text x="858" y="60" text-anchor="end" font-family="${FONT_MONO}" font-size="9" letter-spacing="1.2" fill="${t.inkMuted}">${esc(p.specimen.meta)}</text>

  <circle cx="724" cy="162" r="102" fill="url(#paperHalo)" />
  <circle cx="724" cy="162" r="95" fill="none" stroke="${t.borderStrong}" stroke-width="0.85" stroke-dasharray="3 4" opacity="0.85" />

  <!-- Original Sloth linework (pencil underdrawing + animated ink stroke + gentle float) -->
  <g>
    <animateTransform attributeName="transform" type="translate" values="0 0; 0 -3.5; 0 0" dur="6s" repeatCount="indefinite" />
    <line x1="612" y1="246" x2="836" y2="246" stroke="${t.moss}" stroke-width="1.4" opacity="0.72" />
    <path d="M816 246 C820 237 830 235 835 239 C830 245 822 247 816 246 Z" fill="${t.moss}" opacity="0.78" />
    <path d="M622 246 C618 239 610 239 606 243 C611 247 617 248 622 246 Z" fill="${t.moss}" opacity="0.58" />
    <g transform="translate(632, 66) scale(0.36)">
${slothPencilMarkup}
${slothInkMarkup}
    </g>
  </g>

  <text x="724" y="280" text-anchor="middle" font-family="${FONT_MONO}" font-size="9" letter-spacing="0.4" fill="${t.inkMuted}">${esc(p.specimen.caption)}</text>

  <!-- Bottom index strip -->
  <text x="28" y="320" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.4" fill="${t.inkMuted}">${esc(p.indexLine)}</text>
  <text x="852" y="320" text-anchor="end" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.2" fill="${t.inkSecondary}">${esc(p.portfolioLabel)} <tspan fill="${t.accent}">↗</tspan></text>
</svg>
`;
}

/**
 * Section Ribbon Banner (880 x 40)
 */
function renderSectionHeaderSvg(num, title, note) {
  const t = PALETTE;
  const lineStart = 76 + Math.round(title.length * 10.2);
  const lineEnd = 856 - Math.round(note.length * 6.5) - 22;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="880" height="40" viewBox="0 0 880 40" role="img" aria-label="${esc(num)} ${esc(title)}">
  <rect x="0.5" y="0.5" width="879" height="39" rx="5" fill="${t.bandBg}" stroke="${t.border}" />
  <rect x="0.5" y="0.5" width="4" height="39" rx="2" fill="${t.accent}" />
  <text x="20" y="24.5" font-family="${FONT_MONO}" font-size="12.5" font-weight="700" letter-spacing="1.2" fill="${t.accent}">${esc(num)}</text>
  <text x="44" y="24.5" font-family="${FONT_MONO}" font-size="12.5" fill="${t.inkMuted}">/</text>
  <text x="60" y="24.5" font-family="${FONT_MONO}" font-size="12.5" font-weight="700" letter-spacing="2" fill="${t.ink}">${esc(title)}</text>
  ${lineEnd > lineStart + 24 ? `<line x1="${lineStart}" y1="20" x2="${lineEnd}" y2="20" stroke="${t.borderStrong}" stroke-width="1" stroke-dasharray="2 3" />` : ''}
  <text x="858" y="24" text-anchor="end" font-family="${FONT_MONO}" font-size="10.5" letter-spacing="0.4" fill="${t.inkSecondary}">${esc(note)}</text>
</svg>
`;
}

/**
 * Clickable Archival Work Card (432 x 168)
 */
function renderWorkCardSvg(work, stats) {
  const t = PALETTE;
  const cardAccent = t[work.accentKey] || t.accent;
  const titleFontSize = work.title.length > 18 ? 19.5 : 21;

  let badgeText = work.fallbackBadge;
  const repoStars = stats.repoStars || {};
  const extStarsMap = stats.externalStars || {};

  if (work.repo && repoStars[work.repo] > 0) {
    badgeText = `★ ${repoStars[work.repo]}`;
  } else if (work.externalRepo && extStarsMap[work.externalRepo] > 0) {
    badgeText = `★ ${extStarsMap[work.externalRepo]}`;
  }

  const langDotX = 410 - Math.round(work.lang.length * 6.0) - 11;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="432" height="168" viewBox="0 0 432 168" role="img" aria-label="${esc(work.title)}">
  <rect x="0.5" y="0.5" width="431" height="167" rx="5" fill="${t.bg}" stroke="${t.border}" />
  <rect x="22" y="0.5" width="32" height="3.5" rx="1" fill="${cardAccent}" />

  <!-- Top row: catalog number, category, live badge -->
  <text x="22" y="30" font-family="${FONT_MONO}" font-size="10" font-weight="700" letter-spacing="1.2" fill="${cardAccent}">NO.${esc(work.id)}</text>
  <text x="64" y="30" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.2" fill="${t.inkMuted}">·  ${esc(work.category)}</text>
  <text x="410" y="30" text-anchor="end" font-family="${FONT_MONO}" font-size="10" letter-spacing="0.8" fill="${t.inkSecondary}">${esc(badgeText)}  <tspan fill="${t.accent}">↗</tspan></text>

  <!-- Title and concise role subtitle -->
  <text x="22" y="64" font-family="${FONT_DISPLAY}" font-size="${titleFontSize}" font-weight="700" letter-spacing="-0.4" fill="${t.ink}">${esc(work.title)}</text>
  <text x="410" y="62" text-anchor="end" font-family="${FONT_MONO}" font-size="10" letter-spacing="0.3" fill="${t.inkMuted}">${esc(work.subtitle)}</text>

  <!-- Concise two-line description -->
  <text x="22" y="92" font-family="${FONT_BODY}" font-size="12.2" fill="${t.inkSecondary}">${esc(work.desc1)}</text>
  <text x="22" y="112" font-family="${FONT_BODY}" font-size="12.2" fill="${t.inkSecondary}">${esc(work.desc2)}</text>

  <!-- Footer hairline and stack metadata -->
  <line x1="22" y1="131" x2="410" y2="131" stroke="${t.hairline}" stroke-width="1" stroke-dasharray="2 3" />
  <text x="22" y="151" font-family="${FONT_MONO}" font-size="10" letter-spacing="0.2" fill="${t.inkMuted}">${esc(work.stack)}</text>
  <circle cx="${langDotX}" cy="147.5" r="3" fill="${cardAccent}" />
  <text x="410" y="151" text-anchor="end" font-family="${FONT_MONO}" font-size="10" fill="${t.inkSecondary}">${esc(work.lang)}</text>
</svg>
`;
}

/**
 * Live GitHub Telemetry Observation Sheet (880 x 218)
 */
function renderTelemetrySvg(stats) {
  const t = PALETTE;
  const langPalette = [t.accent, t.moss, t.sky, t.ochre, t.slate];
  const weeklySeries = normalizeSeries(stats.weeklySeries);

  const maxWeek = Math.max(...weeklySeries.map((w) => w.value), 1);
  const barsStartX = 272;
  const barGap = 11.4;
  const barWidth = 7.4;
  const baselineY = 166;
  const maxBarH = 74;

  const barsMarkup = weeklySeries
    .map((w, i) => {
      const ratio = w.value / maxWeek;
      const h = w.value === 0 ? 4 : Math.max(8, Math.round(ratio * maxBarH));
      const x = (barsStartX + i * barGap).toFixed(1);
      const y = (baselineY - h).toFixed(1);
      let fill = t.hairline;
      if (w.value > 0) {
        if (ratio >= 0.78) fill = t.accent;
        else if (ratio >= 0.42) fill = t.moss;
        else fill = t.mossMid;
      }
      const delay = (0.05 + i * 0.025).toFixed(2);
      return `    <rect x="${x}" y="${y}" width="${barWidth}" height="${h}" rx="1.5" fill="${fill}" opacity="0.92"><animate attributeName="height" from="2" to="${h}" dur="0.55s" begin="${delay}s" fill="freeze" /><animate attributeName="y" from="${baselineY - 2}" to="${y}" dur="0.55s" begin="${delay}s" fill="freeze" /></rect>`;
    })
    .join('\n');

  const fmtMonth = (iso) => {
    if (!iso) return '';
    const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const m = Number(iso.slice(5, 7)) - 1;
    return months[m] || '';
  };
  const mStart = fmtMonth(weeklySeries[0]?.start);
  const mMid = fmtMonth(weeklySeries[13]?.start);
  const mEnd = fmtMonth(weeklySeries[25]?.start);

  const languages = stats.languages || [];
  const totalTopPct = languages.reduce((s, l) => s + l.pct, 0) || 100;
  let cursorX = 616;
  const barTotalW = 238;
  const langSegments = languages
    .map((l, idx) => {
      const w =
        idx === languages.length - 1
          ? Math.max(4, 616 + barTotalW - cursorX)
          : Math.max(6, Math.round((l.pct / totalTopPct) * barTotalW));
      const seg = `    <rect x="${cursorX}" y="68" width="${Math.max(2, w - 2)}" height="9" rx="1.5" fill="${langPalette[idx % langPalette.length]}" />`;
      cursorX += w;
      return seg;
    })
    .join('\n');

  const langLegend = languages
    .map((l, idx) => {
      const y = 100 + idx * 20;
      const color = langPalette[idx % langPalette.length];
      return `    <rect x="616" y="${y - 8}" width="7" height="7" rx="1" fill="${color}" />
    <text x="631" y="${y - 1}" font-family="${FONT_MONO}" font-size="10.5" fill="${t.ink}">${esc(l.name)}</text>
    <text x="854" y="${y - 1}" text-anchor="end" font-family="${FONT_MONO}" font-size="10.5" fill="${t.inkSecondary}">${l.pct.toFixed(1)}%</text>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="880" height="218" viewBox="0 0 880 218" role="img" aria-label="GitHub Field Telemetry">
  <rect x="0.5" y="0.5" width="879" height="217" rx="6" fill="${t.bg}" stroke="${t.border}" />
  <rect x="1" y="1" width="878" height="31" rx="5" fill="${t.bgSubtle}" opacity="0.7" />

  <line x1="1" y1="32" x2="879" y2="32" stroke="${t.hairline}" stroke-width="1" />
  <line x1="248" y1="32" x2="248" y2="217" stroke="${t.hairline}" stroke-width="1" />
  <line x1="592" y1="32" x2="592" y2="217" stroke="${t.hairline}" stroke-width="1" />

  <text x="24" y="20.5" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.6" fill="${t.inkMuted}">OBSERVATION LOG  ·  LIVE GITHUB TELEMETRY</text>
  <text x="856" y="20.5" text-anchor="end" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.2" fill="${t.inkMuted}">SYNCED ${esc(stats.syncedDate)} UTC</text>

  <!-- Left column: summary counters -->
  <text x="26" y="57" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.4" fill="${t.inkMuted}">CONTRIBUTIONS · 12M</text>
  <text x="26" y="114" font-family="${FONT_SERIF}" font-size="52" font-weight="700" fill="${t.ink}">${stats.yearContributions}</text>
  <text x="150" y="112" font-family="${FONT_MONO}" font-size="10" fill="${t.accent}">↗ ACTIVE</text>

  <line x1="26" y1="136" x2="222" y2="136" stroke="${t.hairline}" stroke-width="1" stroke-dasharray="2 3" />

  <text x="26" y="158" font-family="${FONT_MONO}" font-size="9" letter-spacing="1" fill="${t.inkMuted}">STARS</text>
  <text x="26" y="185" font-family="${FONT_DISPLAY}" font-size="22" font-weight="700" fill="${t.ink}">${stats.totalStars}</text>

  <text x="104" y="158" font-family="${FONT_MONO}" font-size="9" letter-spacing="1" fill="${t.inkMuted}">REPOS</text>
  <text x="104" y="185" font-family="${FONT_DISPLAY}" font-size="22" font-weight="700" fill="${t.ink}">${stats.publicRepos}</text>

  <text x="172" y="158" font-family="${FONT_MONO}" font-size="9" letter-spacing="1" fill="${t.inkMuted}">DAYS</text>
  <text x="172" y="185" font-family="${FONT_DISPLAY}" font-size="22" font-weight="700" fill="${t.moss}">${stats.activeDays}</text>

  <!-- Middle column: 26-week cadence bars -->
  <text x="272" y="57" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.4" fill="${t.inkMuted}">CADENCE  ·  LAST 26 WEEKS</text>
  <text x="568" y="57" text-anchor="end" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkSecondary}">LATEST: <tspan fill="${t.accent}">${esc(stats.latestRepoName)}</tspan></text>

  <line x1="272" y1="92" x2="568" y2="92" stroke="${t.hairline}" stroke-width="0.8" stroke-dasharray="2 4" />
  <line x1="272" y1="129" x2="568" y2="129" stroke="${t.hairline}" stroke-width="0.8" stroke-dasharray="2 4" />
  <line x1="272" y1="166.5" x2="568" y2="166.5" stroke="${t.border}" stroke-width="1" />

  <g>
${barsMarkup}
  </g>

  <text x="272" y="186" font-family="${FONT_MONO}" font-size="9" letter-spacing="1" fill="${t.inkMuted}">${esc(mStart)}</text>
  <text x="420" y="186" text-anchor="middle" font-family="${FONT_MONO}" font-size="9" letter-spacing="1" fill="${t.inkMuted}">${esc(mMid)}</text>
  <text x="568" y="186" text-anchor="end" font-family="${FONT_MONO}" font-size="9" letter-spacing="1" fill="${t.inkMuted}">${esc(mEnd)}</text>
  <text x="272" y="203" font-family="${FONT_BODY}" font-size="9.8" fill="${t.inkMuted}">Weekly pulse — moss for steady pace, vermilion for peaks</text>

  <!-- Right column: language composition by bytes -->
  <text x="616" y="57" font-family="${FONT_MONO}" font-size="9.5" letter-spacing="1.4" fill="${t.inkMuted}">CODE COMPOSITION</text>
  <text x="854" y="57" text-anchor="end" font-family="${FONT_MONO}" font-size="9" fill="${t.inkMuted}">BY BYTES</text>

  <g>
${langSegments}
  </g>

  <g>
${langLegend}
  </g>
</svg>
`;
}

/**
 * Colophon Footer (880 x 76)
 */
function renderFooterSvg() {
  const t = PALETTE;
  const p = PROFILE;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="880" height="76" viewBox="0 0 880 76" role="img" aria-label="TREE_HEY Colophon">
  <rect x="0.5" y="0.5" width="879" height="75" rx="6" fill="${t.bg}" stroke="${t.border}" />
  <line x1="24" y1="12" x2="856" y2="12" stroke="${t.hairline}" stroke-width="0.8" stroke-dasharray="2 3" />

  <g transform="translate(26, 23)">
    <rect x="0" y="0" width="32" height="32" rx="3" fill="${t.accent}" fill-opacity="0.1" stroke="${t.accent}" stroke-width="1.3" />
    <text x="16" y="21" text-anchor="middle" font-family="${FONT_SERIF}" font-size="13" font-weight="700" fill="${t.accent}">T·H</text>
  </g>
  <text x="70" y="36" font-family="${FONT_MONO}" font-size="10.5" font-weight="700" letter-spacing="1.6" fill="${t.ink}">${esc(p.displayName)}</text>
  <text x="70" y="52" font-family="${FONT_MONO}" font-size="9" letter-spacing="1.1" fill="${t.inkMuted}">COLOPHON · HAND-CRAFTED SVG</text>

  <text x="466" y="43" text-anchor="middle" font-family="${FONT_SERIF}" font-size="15.5" font-style="italic" fill="${t.inkSecondary}">${esc(p.colophonQuote)}</text>

  <circle cx="710" cy="39.5" r="3" fill="${t.moss}" />
  <text x="854" y="43" text-anchor="end" font-family="${FONT_MONO}" font-size="9" letter-spacing="1.1" fill="${t.inkMuted}">${esc(p.colophonHint)}</text>
</svg>
`;
}

// ============================================================================
// 3. Entrypoint
// ============================================================================
async function main() {
  console.log(`[generate-assets] Resolving GitHub telemetry for @${USERNAME}...`);
  const stats = await resolveGitHubStats();
  console.log(
    `[generate-assets] Ready: ${stats.yearContributions} contributions, ${stats.totalStars} stars, ${stats.publicRepos} repos, ${stats.activeDays} active days`
  );

  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  const files = [
    ['hero.svg', renderHeroSvg()],
    ['telemetry.svg', renderTelemetrySvg(stats)],
    ['footer.svg', renderFooterSvg()],
  ];

  for (const sec of SECTIONS) {
    files.push([sec.file, renderSectionHeaderSvg(sec.num, sec.title, sec.note)]);
  }

  for (const work of WORKS) {
    files.push([`work-${work.id}-${work.slug}.svg`, renderWorkCardSvg(work, stats)]);
  }

  for (const [name, content] of files) {
    fs.writeFileSync(path.join(ASSETS_DIR, name), content, 'utf8');
  }

  console.log(`[generate-assets] Wrote ${files.length} SVG assets to assets/`);
}

main().catch((err) => {
  console.error('[generate-assets] Fatal error:', err);
  process.exit(1);
});
