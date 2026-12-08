#!/usr/bin/env node
/**
 * Generates SVG assets for @treehey's GitHub profile.
 * Requires Node.js 22+ (zero external dependencies).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PALETTE, PROFILE, WORKS } from '../config/profile.mjs';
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

function getTodayIso() {
  return new Date().toISOString().slice(0, 10);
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
    throw new Error(`HTTP ${calRes.status} for contributions calendar`);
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
    weeklySeries.push({ start: chunk[0]?.date || '', value: val });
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
  const syncedDate = getTodayIso();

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
        // Ignore single-repo language errors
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
        // Ignore external repo failures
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
      throw new Error('Offline mode requested, but data/telemetry-cache.json is missing.');
    }
    return {
      ...cached,
      syncedDate: String(cached.syncedDate || getTodayIso()).replace(/\./g, '-'),
      weeklySeries: normalizeSeries(cached.weeklySeries),
    };
  }

  try {
    return await fetchLiveStats();
  } catch (err) {
    if (STRICT_LIVE || !cached) {
      throw err;
    }
    console.warn(`[generate-assets] Live API unavailable (${err.message}); using cached snapshot.`);
    const merged = {
      ...cached,
      syncedDate: String(cached.syncedDate || getTodayIso()).replace(/\./g, '-'),
    };
    if (!Array.isArray(merged.weeklySeries) || merged.weeklySeries.length < 26) {
      try {
        const cal = await fetchPublicCalendar();
        merged.yearContributions = cal.yearContributions || merged.yearContributions;
        merged.activeDays = cal.activeDays || merged.activeDays;
        merged.weeklySeries = normalizeSeries(cal.weeklySeries);
        merged.syncedDate = getTodayIso();
        writeCache(merged);
      } catch {
        merged.weeklySeries = normalizeSeries(merged.weeklySeries);
      }
    }
    return merged;
  }
}

/**
 * Hero card (880 x 268): open warm-paper layout with original sloth linework.
 */
function renderHeroSvg() {
  const t = PALETTE;
  const p = PROFILE;

  const slothPencilMarkup = SLOTH_PATHS.map((pathObj) => {
    return `      <path d="${pathObj.d}" transform="${pathObj.transform}" fill="none" stroke="${t.inkMuted}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" opacity="0.14" />`;
  }).join('\n');

  const slothInkMarkup = SLOTH_PATHS.map((pathObj, idx) => {
    const begin = (0.1 + idx * 0.18).toFixed(2);
    const dur = idx < 2 ? '1.7s' : '0.85s';
    const strokeW = idx >= 3 ? '3.7' : '3.1';
    return `      <path d="${pathObj.d}" transform="${pathObj.transform}" fill="none" stroke="${t.ink}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" pathLength="100" stroke-dasharray="102" stroke-dashoffset="0">
        <animate attributeName="stroke-dashoffset" from="102" to="0" dur="${dur}" begin="${begin}s" fill="freeze" calcMode="spline" keySplines="0.22 1 0.36 1" keyTimes="0;1" />
      </path>`;
  }).join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="880" height="268" viewBox="0 0 880 268" role="img" aria-label="Tree_Hey">
  <defs>
    <pattern id="paperDots" width="22" height="22" patternUnits="userSpaceOnUse">
      <circle cx="11" cy="11" r="0.65" fill="${t.dot}" opacity="0.45" />
    </pattern>
  </defs>

  <rect x="0.5" y="0.5" width="879" height="267" rx="8" fill="${t.bg}" stroke="${t.border}" />
  <rect x="1" y="1" width="878" height="266" rx="7" fill="url(#paperDots)" />

  <!-- Left intro -->
  <text x="44" y="48" font-family="${FONT_MONO}" font-size="11" letter-spacing="0.4" fill="${t.inkMuted}">${esc(p.handle)}</text>
  <text x="41" y="118" font-family="${FONT_DISPLAY}" font-size="60" font-weight="800" letter-spacing="-2.2" fill="${t.ink}">${esc(p.displayName)}</text>

  <!-- Simple vermilion stamp -->
  <g transform="translate(328, 70) rotate(-6)" opacity="0.92">
    <rect x="0" y="0" width="76" height="28" rx="3" fill="${t.accent}" fill-opacity="0.07" stroke="${t.accent}" stroke-width="1.5" />
    <text x="38" y="18.5" text-anchor="middle" font-family="${FONT_MONO}" font-size="12" font-weight="700" letter-spacing="2.4" fill="${t.accent}">${esc(p.stampText)}</text>
  </g>

  <text x="44" y="160" font-family="${FONT_SERIF}" font-size="19" fill="${t.ink}">${esc(p.line1)}</text>
  <text x="44" y="187" font-family="${FONT_BODY}" font-size="13.2" fill="${t.inkSecondary}">${esc(p.line2)}</text>

  <line x1="44" y1="212" x2="516" y2="212" stroke="${t.hairline}" stroke-width="1" />
  <circle cx="49" cy="233.5" r="3.2" fill="${t.moss}" />
  <text x="61" y="237.5" font-family="${FONT_MONO}" font-size="11" fill="${t.inkMuted}">${esc(p.currentPrefix)}<tspan fill="${t.ink}" font-weight="600">${esc(p.currentProjects[0])}</tspan> &amp; <tspan fill="${t.ink}" font-weight="600">${esc(p.currentProjects[1])}</tspan></text>

  <!-- Right sloth illustration on a branch -->
  <g>
    <animateTransform attributeName="transform" type="translate" values="0 0; 0 -3; 0 0" dur="6.4s" repeatCount="indefinite" />
    <line x1="600" y1="224" x2="834" y2="224" stroke="${t.moss}" stroke-width="1.4" opacity="0.72" />
    <path d="M812 224 C816 215 826 213 831 217 C826 223 818 225 812 224 Z" fill="${t.moss}" opacity="0.78" />
    <path d="M614 224 C610 217 602 217 598 221 C603 225 609 226 614 224 Z" fill="${t.moss}" opacity="0.56" />
    <g transform="translate(626, 38) scale(0.37)">
${slothPencilMarkup}
${slothInkMarkup}
    </g>
  </g>
</svg>
`;
}

/**
 * Compact work card (432 x 126): 3 clean layers, no clutter.
 */
function renderWorkCardSvg(work, stats) {
  const t = PALETTE;
  const dotColor = t[work.accentKey] || t.accent;

  let badgeText = work.fallbackBadge;
  const repoStars = stats.repoStars || {};
  const extStarsMap = stats.externalStars || {};

  if (work.repo && repoStars[work.repo] > 0) {
    badgeText = `★ ${repoStars[work.repo]}`;
  } else if (work.externalRepo && extStarsMap[work.externalRepo] > 0) {
    badgeText = `★ ${extStarsMap[work.externalRepo]}`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="432" height="126" viewBox="0 0 432 126" role="img" aria-label="${esc(work.title)}">
  <rect x="0.5" y="0.5" width="431" height="125" rx="6" fill="${t.bg}" stroke="${t.border}" />

  <circle cx="24" cy="29" r="3.5" fill="${dotColor}" />
  <text x="36" y="34" font-family="${FONT_DISPLAY}" font-size="17.5" font-weight="700" letter-spacing="-0.3" fill="${t.ink}">${esc(work.title)}</text>
  <text x="410" y="33" text-anchor="end" font-family="${FONT_MONO}" font-size="10.5" fill="${t.inkMuted}">${esc(badgeText)} <tspan fill="${t.accent}">↗</tspan></text>

  <text x="22" y="62" font-family="${FONT_BODY}" font-size="12.4" fill="${t.inkSecondary}">${esc(work.desc1)}</text>
  <text x="22" y="81" font-family="${FONT_BODY}" font-size="12.4" fill="${t.inkSecondary}">${esc(work.desc2)}</text>

  <text x="22" y="107" font-family="${FONT_MONO}" font-size="10" fill="${t.inkMuted}">${esc(work.stack)}</text>
</svg>
`;
}

/**
 * Clean GitHub activity card (880 x 176): real numbers without HUD clutter.
 */
function renderTelemetrySvg(stats) {
  const t = PALETTE;
  const langPalette = [t.accent, t.moss, t.sky, t.ochre, t.slate];
  const weeklySeries = normalizeSeries(stats.weeklySeries);

  const maxWeek = Math.max(...weeklySeries.map((w) => w.value), 1);
  const barsStartX = 268;
  const barGap = 11.4;
  const barWidth = 7.4;
  const baselineY = 136;
  const maxBarH = 70;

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
      const delay = (0.04 + i * 0.022).toFixed(2);
      return `    <rect x="${x}" y="${y}" width="${barWidth}" height="${h}" rx="1.5" fill="${fill}" opacity="0.92"><animate attributeName="height" from="2" to="${h}" dur="0.5s" begin="${delay}s" fill="freeze" /><animate attributeName="y" from="${baselineY - 2}" to="${y}" dur="0.5s" begin="${delay}s" fill="freeze" /></rect>`;
    })
    .join('\n');

  const fmtMonth = (iso) => {
    if (!iso) return '';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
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
      const seg = `    <rect x="${cursorX}" y="46" width="${Math.max(2, w - 2)}" height="8" rx="1.5" fill="${langPalette[idx % langPalette.length]}" />`;
      cursorX += w;
      return seg;
    })
    .join('\n');

  const langLegend = languages
    .map((l, idx) => {
      const y = 78 + idx * 19;
      const color = langPalette[idx % langPalette.length];
      return `    <rect x="616" y="${y - 8}" width="7" height="7" rx="1" fill="${color}" />
    <text x="631" y="${y - 1}" font-family="${FONT_MONO}" font-size="10.5" fill="${t.ink}">${esc(l.name)}</text>
    <text x="854" y="${y - 1}" text-anchor="end" font-family="${FONT_MONO}" font-size="10.5" fill="${t.inkSecondary}">${l.pct.toFixed(1)}%</text>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="880" height="176" viewBox="0 0 880 176" role="img" aria-label="GitHub activity summary">
  <rect x="0.5" y="0.5" width="879" height="175" rx="6" fill="${t.bg}" stroke="${t.border}" />

  <line x1="244" y1="20" x2="244" y2="156" stroke="${t.hairline}" stroke-width="1" />
  <line x1="590" y1="20" x2="590" y2="156" stroke="${t.hairline}" stroke-width="1" />

  <!-- Left column -->
  <text x="26" y="34" font-family="${FONT_MONO}" font-size="10" fill="${t.inkMuted}">Contributions (12m)</text>
  <text x="26" y="88" font-family="${FONT_SERIF}" font-size="48" font-weight="700" fill="${t.ink}">${stats.yearContributions}</text>

  <line x1="26" y1="108" x2="218" y2="108" stroke="${t.hairline}" stroke-width="1" />

  <text x="26" y="136" font-family="${FONT_DISPLAY}" font-size="19" font-weight="700" fill="${t.ink}">${stats.totalStars}</text>
  <text x="26" y="153" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkMuted}">stars</text>

  <text x="98" y="136" font-family="${FONT_DISPLAY}" font-size="19" font-weight="700" fill="${t.ink}">${stats.publicRepos}</text>
  <text x="98" y="153" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkMuted}">repos</text>

  <text x="164" y="136" font-family="${FONT_DISPLAY}" font-size="19" font-weight="700" fill="${t.moss}">${stats.activeDays}</text>
  <text x="164" y="153" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkMuted}">active days</text>

  <!-- Middle column -->
  <text x="268" y="34" font-family="${FONT_MONO}" font-size="10" fill="${t.inkMuted}">Last 26 weeks</text>
  <text x="564" y="34" text-anchor="end" font-family="${FONT_MONO}" font-size="10" fill="${t.inkMuted}">Latest: <tspan fill="${t.ink}">${esc(stats.latestRepoName)}</tspan></text>

  <line x1="268" y1="68" x2="564" y2="68" stroke="${t.hairline}" stroke-width="0.8" stroke-dasharray="2 4" />
  <line x1="268" y1="102" x2="564" y2="102" stroke="${t.hairline}" stroke-width="0.8" stroke-dasharray="2 4" />
  <line x1="268" y1="136.5" x2="564" y2="136.5" stroke="${t.border}" stroke-width="1" />

  <g>
${barsMarkup}
  </g>

  <text x="268" y="155" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkMuted}">${esc(mStart)}</text>
  <text x="416" y="155" text-anchor="middle" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkMuted}">${esc(mMid)}</text>
  <text x="564" y="155" text-anchor="end" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkMuted}">${esc(mEnd)}</text>

  <!-- Right column -->
  <text x="616" y="34" font-family="${FONT_MONO}" font-size="10" fill="${t.inkMuted}">Languages</text>
  <text x="854" y="34" text-anchor="end" font-family="${FONT_MONO}" font-size="9.5" fill="${t.inkMuted}">${esc(stats.syncedDate)}</text>

  <g>
${langSegments}
  </g>

  <g>
${langLegend}
  </g>
</svg>
`;
}

async function main() {
  console.log(`[generate-assets] Resolving GitHub data for @${USERNAME}...`);
  const stats = await resolveGitHubStats();
  console.log(
    `[generate-assets] Ready: ${stats.yearContributions} contributions, ${stats.totalStars} stars, ${stats.publicRepos} repos, ${stats.activeDays} active days`
  );

  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  const files = [
    ['hero.svg', renderHeroSvg()],
    ['telemetry.svg', renderTelemetrySvg(stats)],
    ...WORKS.map((work) => [`work-${work.id}-${work.slug}.svg`, renderWorkCardSvg(work, stats)]),
  ];

  const expectedSet = new Set(files.map(([name]) => name));
  for (const existing of fs.readdirSync(ASSETS_DIR)) {
    if (existing.endsWith('.svg') && !expectedSet.has(existing)) {
      fs.unlinkSync(path.join(ASSETS_DIR, existing));
    }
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
