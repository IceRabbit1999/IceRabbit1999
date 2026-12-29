import fs from "node:fs/promises";
import path from "node:path";

const STEAM_API_KEY = process.env.STEAM_API_KEY;
const STEAM_ID = process.env.STEAM_ID;
const OUTPUT_PATH = process.env.OUTPUT_PATH || "assets/metrics.steam.svg";
const RECENT_LIMIT = Number(process.env.RECENT_LIMIT || 3);
const MOST_PLAYED_LIMIT = Number(process.env.MOST_PLAYED_LIMIT || 3);
const IGNORE_IDS = new Set(
  (process.env.IGNORE_APP_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
);

if (!STEAM_API_KEY || !STEAM_ID) {
  console.error("Missing STEAM_API_KEY or STEAM_ID environment variable.");
  process.exit(1);
}

const API_BASE = "https://api.steampowered.com";

async function fetchSteamJson(endpoint, params) {
  const qs = new URLSearchParams({ key: STEAM_API_KEY, format: "json", ...params });
  let res;
  try {
    res = await fetch(`${API_BASE}/${endpoint}?${qs.toString()}`);
  } catch {
    throw new Error(`Network error while requesting Steam API (${endpoint})`);
  }
  if (!res.ok) {
    throw new Error(`Steam API (${endpoint}) returned HTTP ${res.status}`);
  }
  return res.json();
}

async function fetchImageDataUri(urls) {
  for (const url of urls) {
    if (!url) continue;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; SteamCardBot/1.0)" },
      });
      if (!res.ok) continue;
      const contentType = (res.headers.get("content-type") || "").split(";")[0].trim();
      if (!contentType.startsWith("image/")) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 32) continue;
      return `data:${contentType};base64,${buf.toString("base64")}`;
    } catch {
      // 自动尝试下一个备用 CDN 地址，绝不抛出中断
    }
  }
  return null;
}

function escapeXml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateText(str = "", maxUnits = 26) {
  let units = 0;
  let out = "";
  for (const ch of String(str)) {
    const w = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/.test(ch) ? 1.8 : 1;
    if (units + w > maxUnits) return `${out.trimEnd()}…`;
    units += w;
    out += ch;
  }
  return out;
}

function formatHours(minutes = 0) {
  const hrs = minutes / 60;
  if (hrs >= 100) return `${Math.round(hrs).toLocaleString("en-US")} hrs`;
  return `${hrs.toFixed(1)} hrs`;
}

function getPlayerStatus(player) {
  if (player.gameextrainfo) {
    return { label: `Playing ${truncateText(player.gameextrainfo, 28)}`, color: "#3fb950" };
  }
  const map = {
    0: { label: "Offline", color: "#8b949e" },
    1: { label: "Online", color: "#58a6ff" },
    2: { label: "Busy", color: "#f85149" },
    3: { label: "Away", color: "#d29922" },
    4: { label: "Snooze", color: "#d29922" },
    5: { label: "Looking to trade", color: "#58a6ff" },
    6: { label: "Looking to play", color: "#3fb950" },
  };
  return map[player.personastate] || map[0];
}

async function fetchGameBanner(game) {
  const id = game.appid;
  const candidates = [
    `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/capsule_231x87.jpg`,
    `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${id}/header.jpg`,
    `https://cdn.akamai.steamstatic.com/steam/apps/${id}/capsule_231x87.jpg`,
    `https://cdn.akamai.steamstatic.com/steam/apps/${id}/header.jpg`,
  ];
  if (game.img_icon_url) {
    candidates.push(
      `https://media.steampowered.com/steamcommunity/public/images/apps/${id}/${game.img_icon_url}.jpg`
    );
  }
  return fetchImageDataUri(candidates);
}

function renderGameRow({ game, banner, colX, rowY, clipId, mode, maxMinutes }) {
  const rowW = 384;
  const rowH = 52;
  const imgX = colX + 8;
  const imgY = rowY + 6;
  const imgW = 106;
  const imgH = 40;
  const textX = colX + 126;
  const barW = 244;

  const title = escapeXml(truncateText(game.name || `App ${game.appid}`, 27));
  let subText = "";
  let ratio = 0;

  if (mode === "recent") {
    const recentPart = game.playtime_2weeks
      ? `${formatHours(game.playtime_2weeks)} past 2w`
      : "Recently played";
    const totalPart = `${formatHours(game.playtime_forever || 0)} total`;
    subText = escapeXml(`${recentPart} · ${totalPart}`);
    const base = game.playtime_2weeks || game.playtime_forever || 0;
    ratio = maxMinutes > 0 ? Math.max(0.06, Math.min(1, base / maxMinutes)) : 0.06;
  } else {
    subText = escapeXml(`${formatHours(game.playtime_forever || 0)} on record`);
    ratio = maxMinutes > 0 ? Math.max(0.06, Math.min(1, (game.playtime_forever || 0) / maxMinutes)) : 0.06;
  }

  const fillW = Math.round(barW * ratio);
  const barClass = mode === "recent" ? "bar-recent" : "bar-most";

  const thumb = banner
    ? `<image href="${banner}" x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})" />`
    : `<rect x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" rx="5" class="thumb-fallback" />
       <text x="${imgX + imgW / 2}" y="${imgY + 24}" text-anchor="middle" class="muted" font-size="11">STEAM</text>`;

  return {
    clipDef: `<clipPath id="${clipId}"><rect x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" rx="5" /></clipPath>`,
    markup: `
    <g>
      <rect x="${colX}" y="${rowY}" width="${rowW}" height="${rowH}" rx="8" class="row-bg" />
      ${thumb}
      <text x="${textX}" y="${rowY + 20}" class="game-title">${title}</text>
      <text x="${textX}" y="${rowY + 35}" class="muted" font-size="11.5">${subText}</text>
      <rect x="${textX}" y="${rowY + 42}" width="${barW}" height="3.5" rx="2" class="bar-track" />
      <rect x="${textX}" y="${rowY + 42}" width="${fillW}" height="3.5" rx="2" class="${barClass}" />
    </g>`,
  };
}

function renderSvg({
  player,
  level,
  totalGames,
  totalMinutes,
  avatarUri,
  recentGames,
  mostPlayedGames,
  banners,
  isRecentFallback,
}) {
  const status = getPlayerStatus(player);
  const playerName = escapeXml(truncateText(player.personaname || "Steam Player", 22));
  const statusLabel = escapeXml(status.label);
  const totalHoursStr = escapeXml(formatHours(totalMinutes));
  const gamesCountStr = escapeXml(String(totalGames));
  const levelStr = escapeXml(level != null ? `Lv. ${level}` : "—");

  // 根据左右两栏较多的行数动态计算高度
  const rows = Math.max(recentGames.length, mostPlayedGames.length, 1);
  const listStartY = 132;
  const contentBottom = listStartY + rows * 62 - 10;
  const svgHeight = contentBottom + 20;
  const emptyBoxH = contentBottom - listStartY;

  const recentMax = Math.max(
    1,
    ...recentGames.map((g) => (isRecentFallback ? g.playtime_forever || 0 : g.playtime_2weeks || g.playtime_forever || 0))
  );
  const mostMax = Math.max(1, ...mostPlayedGames.map((g) => g.playtime_forever || 0));

  const clipDefs = [
    `<clipPath id="avatar-clip"><rect x="24" y="20" width="52" height="52" rx="10" /></clipPath>`,
  ];

  const renderColumnRows = (list, colX, mode, maxMinutes, prefix) => {
    if (!list.length) {
      return `
        <rect x="${colX}" y="${listStartY}" width="384" height="${emptyBoxH}" rx="8" class="row-bg" />
        <text x="${colX + 192}" y="${listStartY + Math.round(emptyBoxH / 2) + 4}" text-anchor="middle" class="muted" font-size="12.5">No public game data available</text>`;
    }
    return list
      .map((game, idx) => {
        const rendered = renderGameRow({
          game,
          banner: banners.get(game.appid) || null,
          colX,
          rowY: listStartY + idx * 62,
          clipId: `${prefix}-${idx}`,
          mode,
          maxMinutes,
        });
        clipDefs.push(rendered.clipDef);
        return rendered.markup;
      })
      .join("\n");
  };

  const recentMarkup = renderColumnRows(recentGames, 24, "recent", recentMax, "recent");
  const mostMarkup = renderColumnRows(mostPlayedGames, 432, "most", mostMax, "most");

  const avatarEl = avatarUri
    ? `<image href="${avatarUri}" x="24" y="20" width="52" height="52" preserveAspectRatio="xMidYMid slice" clip-path="url(#avatar-clip)" />`
    : `<rect x="24" y="20" width="52" height="52" rx="10" class="thumb-fallback" />`;

  const statBoxes = [
    { label: "STEAM LEVEL", value: levelStr, x: 490 },
    { label: "OWNED GAMES", value: gamesCountStr, x: 602 },
    { label: "TOTAL PLAYTIME", value: totalHoursStr, x: 714 },
  ]
    .map(
      (b) => `
      <rect x="${b.x}" y="24" width="102" height="44" rx="8" class="row-bg" />
      <text x="${b.x + 51}" y="40" text-anchor="middle" class="stat-label">${b.label}</text>
      <text x="${b.x + 51}" y="58" text-anchor="middle" class="stat-value">${b.value}</text>`
    )
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="${svgHeight}" viewBox="0 0 840 ${svgHeight}" role="img" aria-label="Steam Gaming Profile">
  <style>
    svg {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", Helvetica, Arial, sans-serif;
    }
    .card-bg { fill: #ffffff; stroke: #d0d7de; stroke-width: 1; }
    .row-bg { fill: #f6f8fa; stroke: #e5e9ef; stroke-width: 1; }
    .thumb-fallback { fill: #eaeef2; }
    .divider { stroke: #d8dee4; stroke-width: 1; }
    .title { fill: #1f2328; font-size: 18px; font-weight: 700; }
    .section-title { fill: #1f2328; font-size: 12px; font-weight: 700; letter-spacing: 0.5px; }
    .game-title { fill: #1f2328; font-size: 13px; font-weight: 600; }
    .stat-label { fill: #656d76; font-size: 9.5px; font-weight: 600; letter-spacing: 0.4px; }
    .stat-value { fill: #1f2328; font-size: 13.5px; font-weight: 700; }
    .muted { fill: #656d76; }
    .bar-track { fill: #d8dee4; }
    .bar-recent { fill: #1f883d; }
    .bar-most { fill: #0969da; }
    .status-ring { stroke: #ffffff; stroke-width: 2.5; }

    @media (prefers-color-scheme: dark) {
      .card-bg { fill: #0d1117; stroke: #30363d; }
      .row-bg { fill: #161b22; stroke: #262c36; }
      .thumb-fallback { fill: #21262d; }
      .divider { stroke: #21262d; }
      .title { fill: #e6edf3; }
      .section-title { fill: #e6edf3; }
      .game-title { fill: #e6edf3; }
      .stat-label { fill: #8b949e; }
      .stat-value { fill: #e6edf3; }
      .muted { fill: #8b949e; }
      .bar-track { fill: #262c36; }
      .bar-recent { fill: #3fb950; }
      .bar-most { fill: #58a6ff; }
      .status-ring { stroke: #0d1117; }
    }
  </style>

  <defs>
    ${clipDefs.join("\n    ")}
  </defs>

  <!-- Card Container -->
  <rect x="0.5" y="0.5" width="839" height="${svgHeight - 1}" rx="12" class="card-bg" />

  <!-- Player Header -->
  ${avatarEl}
  <circle cx="72" cy="68" r="6" fill="${status.color}" class="status-ring" />
  <text x="90" y="42" class="title">${playerName}</text>
  <circle cx="95" cy="58" r="3.5" fill="${status.color}" />
  <text x="104" y="62" class="muted" font-size="12.5">${statusLabel}</text>
  ${statBoxes}

  <!-- Divider -->
  <line x1="24" y1="88" x2="816" y2="88" class="divider" />

  <!-- Left Column: Recently Played -->
  <circle cx="29" cy="113" r="4" class="bar-recent" />
  <text x="40" y="117" class="section-title">RECENTLY PLAYED</text>
  <text x="408" y="117" text-anchor="end" class="muted" font-size="11">${isRecentFallback ? "Latest activity" : "Past 2 weeks"}</text>
  ${recentMarkup}

  <!-- Middle Vertical Divider -->
  <line x1="420" y1="104" x2="420" y2="${contentBottom}" class="divider" />

  <!-- Right Column: Most Played -->
  <circle cx="437" cy="113" r="4" class="bar-most" />
  <text x="448" y="117" class="section-title">MOST PLAYED</text>
  <text x="816" y="117" text-anchor="end" class="muted" font-size="11">All time</text>
  ${mostMarkup}
</svg>
`;
}

async function main() {
  const [summaryData, levelData, ownedData, recentData] = await Promise.all([
    fetchSteamJson("ISteamUser/GetPlayerSummaries/v0002", { steamids: STEAM_ID }),
    fetchSteamJson("IPlayerService/GetSteamLevel/v1", { steamid: STEAM_ID }).catch(() => ({ response: {} })),
    fetchSteamJson("IPlayerService/GetOwnedGames/v0001", {
      steamid: STEAM_ID,
      include_appinfo: "1",
      include_played_free_games: "1",
    }),
    fetchSteamJson("IPlayerService/GetRecentlyPlayedGames/v0001", {
      steamid: STEAM_ID,
      count: String(RECENT_LIMIT + IGNORE_IDS.size),
    }).catch(() => ({ response: {} })),
  ]);

  const player = summaryData?.response?.players?.[0];
  if (!player) {
    throw new Error("Steam player profile not found. Please verify STEAM_ID and privacy settings.");
  }

  const level = levelData?.response?.player_level ?? null;
  const ownedGames = ownedData?.response?.games || [];
  const totalGames = Math.max(ownedData?.response?.game_count || 0, ownedGames.length);
  const totalMinutes = ownedGames.reduce((sum, g) => sum + (g.playtime_forever || 0), 0);

  const visibleOwned = ownedGames.filter((g) => !IGNORE_IDS.has(String(g.appid)));

  const mostPlayedGames = [...visibleOwned]
    .sort((a, b) => (b.playtime_forever || 0) - (a.playtime_forever || 0))
    .slice(0, MOST_PLAYED_LIMIT);

  let recentGames = (recentData?.response?.games || [])
    .filter((g) => !IGNORE_IDS.has(String(g.appid)))
    .slice(0, RECENT_LIMIT);

  let isRecentFallback = false;
  if (recentGames.length === 0 && visibleOwned.length > 0) {
    isRecentFallback = true;
    recentGames = [...visibleOwned]
      .filter((g) => (g.rtime_last_played || 0) > 0)
      .sort((a, b) => (b.rtime_last_played || 0) - (a.rtime_last_played || 0))
      .slice(0, RECENT_LIMIT);
  }

  const uniqueGames = new Map();
  for (const g of [...recentGames, ...mostPlayedGames]) {
    if (!uniqueGames.has(g.appid)) uniqueGames.set(g.appid, g);
  }

  const [avatarUri, ...bannerEntries] = await Promise.all([
    fetchImageDataUri([player.avatarfull, player.avatarmedium, player.avatar]),
    ...[...uniqueGames.values()].map(async (g) => [g.appid, await fetchGameBanner(g)]),
  ]);

  const banners = new Map(bannerEntries);
  const svg = renderSvg({
    player,
    level,
    totalGames,
    totalMinutes,
    avatarUri,
    recentGames,
    mostPlayedGames,
    banners,
    isRecentFallback,
  });

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, svg, "utf8");
  console.log(`Generated ${OUTPUT_PATH} (${(Buffer.byteLength(svg) / 1024).toFixed(1)} KB)`);
}

main().catch((err) => {
  console.error("Failed to generate Steam card:", err.message);
  process.exit(1);
});
