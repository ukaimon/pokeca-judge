/**
 * Cloudflare Worker: ポケカ店頭判定アプリ用 PokeInvest API 中継プロキシ
 * - 無料枠: 1日100,000リクエスト（クレカ不要）
 * - PokeInvest 無料APIキー (月500回) を Worker の Secret `POKEINVEST_API_KEY` に安全保管
 * - USD -> JPY 為替レートを自動取得（6時間メモリキャッシュ）
 *
 * デプロイ手順:
 * 1. https://dash.cloudflare.com -> Workers & Pages -> Create Worker
 * 2. このファイルの中身をそのまま貼り付けて Deploy
 * 3. Worker の Settings -> Variables and Secrets -> Add Secret:
 *    Name: POKEINVEST_API_KEY / Value: 取得した無料APIキー
 * 4. 発行された https://xxxx.workers.dev をアプリの「API連携URL」に設定
 */

const POKEINVEST_BASE = "https://www.pokeinvest.io";
const FX_URL = "https://open.er-api.com/v6/latest/USD";

const JP_SET_NAMES = {
  SV2A: "Japanese 151",
  SV8A: "Japanese Terastal Festival",
  SV4A: "Japanese Shiny Treasure",
  SV2D: "Japanese Clay Burst",
  SV3: "Japanese Ruler of the Black Flame",
  SV8: "Japanese Super Electric Breaker",
  SV9: "Japanese Battle Partners",
  SV9A: "Japanese Heat Wave Arena",
  SV10: "Japanese Glory of Team Rocket",
  SV1V: "Japanese Violet ex",
  SV1S: "Japanese Scarlet ex",
  SV5A: "Japanese Crimson Haze",
  SV7A: "Japanese Paradise Dragona",
  S12A: "Japanese VSTAR Universe",
  S11: "Japanese Lost Abyss",
  S6A: "Japanese Eevee Heroes",
  "SV-P": "Japanese Promo"
};

let cachedFx = { rate: 155, ts: 0 };

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "public, max-age=3600"
  };
}

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: corsHeaders() });
}

async function getUsdJpy() {
  const now = Date.now();
  if (now - cachedFx.ts < 6 * 3600 * 1000 && cachedFx.rate > 0) {
    return cachedFx.rate;
  }
  try {
    const r = await fetch(FX_URL);
    const data = await r.json();
    const rate = Number(data?.rates?.JPY);
    if (rate > 50 && rate < 300) {
      cachedFx = { rate, ts: now };
      return rate;
    }
  } catch {
    // Fallback to last known rate
  }
  return cachedFx.rate;
}

async function piFetch(path, apiKey) {
  const headers = {
    Accept: "application/json",
    "User-Agent": "pokeca-judge-worker/1.0"
  };
  if (apiKey) headers["X-API-Key"] = apiKey;
  const r = await fetch(`${POKEINVEST_BASE}${path}`, { headers });
  const text = await r.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 200) };
  }
  if (!r.ok) {
    const msg = data?.error || data?.message || `PokeInvest HTTP ${r.status}`;
    throw new Error(msg);
  }
  return data;
}

function parseCardCode(code) {
  const clean = String(code || "").trim();
  const parts = clean.split(/\s+/);
  const setId = (parts[0] || "").toUpperCase();
  const rest = parts.slice(1).join(" ");
  const numMatch = rest.match(/^0*(\d+)/);
  const num = numMatch ? numMatch[1] : rest;
  return { setId, num };
}

function pickBestCandidate(cards, setId, num) {
  if (!Array.isArray(cards) || !cards.length) return null;
  const jpOnly = cards.filter(c => /japanese/i.test(String(c.set || "")));
  const pool = jpOnly.length ? jpOnly : cards;
  const exactNum = pool.find(c => String(c.number || "").replace(/^0+/, "") === String(num));
  return exactNum || pool[0];
}

function roundYen(usd, fx) {
  if (!usd || usd <= 0) return 0;
  return Math.round((usd * fx) / 100) * 100;
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }
    const url = new URL(request.url);
    if (url.pathname === "/health" || url.pathname === "/") {
      return jsonRes({
        ok: true,
        service: "pokeca-judge-pokeinvest-proxy",
        has_api_key: Boolean(env.POKEINVEST_API_KEY)
      });
    }
    if (url.pathname !== "/card") {
      return jsonRes({ error: "Not found" }, 404);
    }

    try {
      const apiKey = env.POKEINVEST_API_KEY || "";
      const code = url.searchParams.get("code") || "";
      let piId = (url.searchParams.get("pi_id") || "").trim();
      const withPop = url.searchParams.get("pop") === "1";

      let searchCard = null;
      if (!piId) {
        const { setId, num } = parseCardCode(code);
        const setQuery = JP_SET_NAMES[setId] || `Japanese ${setId}`;
        const q = `${setQuery} ${num}`.trim();
        const searchRes = await piFetch(`/api/search?q=${encodeURIComponent(q)}`, apiKey);
        searchCard = pickBestCandidate(searchRes.cards, setId, num);
        if (!searchCard?.id) {
          // Fallback query using raw setId + num
          const fbRes = await piFetch(`/api/search?q=${encodeURIComponent(`Japanese ${setId} ${num}`)}`, apiKey);
          searchCard = pickBestCandidate(fbRes.cards, setId, num);
        }
        if (!searchCard?.id) {
          return jsonRes({ error: `PokeInvestに該当カードが見つかりませんでした (${code})` }, 404);
        }
        piId = searchCard.id;
      }

      const [priceRes, fxRate] = await Promise.all([
        piFetch(`/api/prices/${encodeURIComponent(piId)}`, apiKey),
        getUsdJpy()
      ]);

      const graded = Array.isArray(priceRes.graded) ? priceRes.graded : [];
      const findGrade = g =>
        graded.find(
          x => String(x.grader || "").toUpperCase() === "PSA" && String(x.grade) === String(g)
        );

      const g10 = findGrade("10");
      const g9 = findGrade("9");
      const g8 = findGrade("8");

      const p10Usd = Number(g10?.median_usd || searchCard?.psa_10_usd || 0);
      const p9Usd = Number(g9?.median_usd || 0);
      const p8Usd = Number(g8?.median_usd || 0);

      const p10 = roundYen(p10Usd, fxRate);
      const p9 = p9Usd > 0 ? roundYen(p9Usd, fxRate) : p10 > 0 ? roundYen(p10Usd * 0.45, fxRate) : 0;
      const p8 = p8Usd > 0 ? roundYen(p8Usd, fxRate) : p9 > 0 ? Math.round((p9 * 0.72) / 100) * 100 : 0;

      const s10 = Number(g10?.sales || 0);
      const s9 = Number(g9?.sales || 0);
      const s8 = Number(g8?.sales || 0);
      const volTotal = s10 + s9 + s8;
      const trendPct =
        typeof g10?.change_vs_previous_window === "number"
          ? Math.round(g10.change_vs_previous_window * 1000) / 10
          : 0;

      let popTotal = Number(searchCard?.psa_population || 0);
      let pop10 = 0;
      if (withPop) {
        try {
          const popRes = await piFetch(`/api/population/${encodeURIComponent(piId)}`, apiKey);
          popTotal = Number(popRes?.population?.total || popTotal);
          pop10 = Number(popRes?.population?.psa_10 || 0);
        } catch {
          // Optional; keep partial pop
        }
      }

      const today = new Date().toISOString().slice(0, 10);
      return jsonRes({
        ok: true,
        pokeinvest_id: piId,
        matched_name: searchCard?.name || priceRes?.name || "",
        matched_set: searchCard?.set || priceRes?.set_name || "",
        fx_usd_jpy: Math.round(fxRate * 100) / 100,
        price_updated_at: g10?.newest_sale?.date || today,
        prices: { psa10: p10, psa9: p9, psa8: p8 },
        prices_usd: { psa10: p10Usd, psa9: p9Usd, psa8: p8Usd },
        volume_30d: { total: volTotal, psa10: s10, psa9: s9, psa8: s8 },
        avg_days_to_sell: volTotal > 0 ? Math.max(3, Math.min(30, Math.round(30 / volTotal))) : 15,
        trend_30d_pct: trendPct,
        psa_pop: { total: popTotal, psa10: pop10, growth_30d_pct: 0 },
        attribution: { label: "Prices by PokeInvest", url: "https://www.pokeinvest.io" }
      });
    } catch (err) {
      return jsonRes({ error: err.message || "API取得に失敗しました" }, 502);
    }
  }
};
