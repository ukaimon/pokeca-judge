import {
  buildHistoryCsv,
  calcFunda,
  evaluateCard,
  filterCards,
  fmtYen,
  getRepresentativeRankScore,
  getSnkrdunkUrl,
  sliceWeeklyHistory,
  todayStr
} from "./calc.js";

const LS_FUNDA = "pokeca_judge_funda_overrides_v1";
const LS_HIST = "pokeca_judge_history_v1";
const LS_API_SETTINGS = "pokeca_judge_api_settings_v1";
const LS_API_CACHE = "pokeca_judge_api_cache_v1";
const DEFAULT_API_PROXY_URL = "https://lucky-hall-6c85.yunone0608.workers.dev";
const API_CACHE_TTL_MS = 24 * 3600 * 1000;

const VERDICT_LABELS = {
  buy: "買い",
  consider: "検討",
  skip: "見送り"
};

const state = {
  thresholds: null,
  fees: null,
  cards: [],
  cardsMeta: null,
  selectedId: null,
  isCustom: false,
  rarityFilter: "ALL",
  range: "1m",
  priceOverrides: {},
  chart: null,
  deferredInstallPrompt: null,
  fundaOverrides: loadLS(LS_FUNDA, {}),
  history: loadLS(LS_HIST, []),
  apiSettings: (() => {
    const saved = loadLS(LS_API_SETTINGS, null);
    return {
      proxyUrl: (saved?.proxyUrl || DEFAULT_API_PROXY_URL).trim(),
      autoFetch: saved?.autoFetch !== false,
      factor: Number(saved?.factor) || 1.0
    };
  })(),
  apiCache: loadLS(LS_API_CACHE, {}),
  fetchingCardId: null
};

function $(id) {
  return document.getElementById(id);
}

function loadLS(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveLS(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Ignore storage quota errors
  }
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function kv(k, v) {
  return `<div class="kv"><span class="muted">${k}</span><b>${v}</b></div>`;
}

function getCachedApiData(cardId) {
  const entry = state.apiCache?.[cardId];
  if (!entry || !entry.fetchedAt) return null;
  if (Date.now() - entry.fetchedAt > API_CACHE_TTL_MS) return null;
  return entry;
}

function applyFactor(yen, factor) {
  const v = Number(yen) || 0;
  if (v <= 0) return 0;
  return Math.round((v * factor) / 100) * 100;
}

function getEffectiveCard() {
  if (state.isCustom) {
    return {
      id: "custom",
      code: $("customCode").value.trim() || "CUSTOM",
      name: $("customName").value.trim() || "任意カード",
      rarity: "-",
      set_name: "任意試算",
      is_dummy: false,
      price_updated_at: todayStr(),
      prices: {
        psa10: Math.max(0, Number($("customP10").value) || 0),
        psa9: Math.max(0, Number($("customP9").value) || 0),
        psa8: Math.max(0, Number($("customP8").value) || 0)
      },
      volume_30d: {
        total: Math.max(0, Number($("customVol").value) || 0),
        psa10: null,
        psa9: null,
        psa8: null
      },
      avg_days_to_sell: Math.max(1, Number($("customDays").value) || 10),
      trend_30d_pct: 0,
      psa_pop: { total: 0, psa10: 0, growth_30d_pct: 0 },
      history: null
    };
  }
  const base = state.cards.find(c => c.id === state.selectedId) || state.cards[0];
  const ov = state.priceOverrides[base.id] || {};
  const cached = getCachedApiData(base.id);
  const factor = Number(state.apiSettings?.factor) || 1.0;

  const mergedPrices = cached?.prices
    ? {
        psa10: applyFactor(cached.prices.psa10, factor),
        psa9: applyFactor(cached.prices.psa9, factor),
        psa8: applyFactor(cached.prices.psa8, factor)
      }
    : base.prices;

  return {
    ...base,
    pokeinvest_id: cached?.pokeinvest_id || base.pokeinvest_id || "",
    price_updated_at: cached?.price_updated_at || base.price_updated_at,
    prices: {
      psa10: ov.psa10 ?? mergedPrices.psa10,
      psa9: ov.psa9 ?? mergedPrices.psa9,
      psa8: ov.psa8 ?? mergedPrices.psa8
    },
    volume_30d: cached?.volume_30d || base.volume_30d,
    avg_days_to_sell: cached?.avg_days_to_sell ?? base.avg_days_to_sell,
    trend_30d_pct: cached?.trend_30d_pct ?? base.trend_30d_pct,
    psa_pop: cached?.psa_pop?.total ? cached.psa_pop : base.psa_pop,
    isApiData: Boolean(cached),
    isManualPrice: ov.psa10 != null || ov.psa9 != null || ov.psa8 != null
  };
}

function evaluateCurrent() {
  const card = getEffectiveCard();
  return evaluateCard({
    card,
    buyPrice: $("buyPrice").value,
    psaPlanKey: $("planSelect").value,
    extraFees: {
      insurance_and_return_yen: $("feeInsurance").value,
      admin_fee_yen: $("feeAdmin").value,
      outbound_and_supplies_yen: $("feeOutbound").value
    },
    channelKey: $("channelSelect").value,
    channelOverrides: {
      snkrdunkRatePct: $("snkrdunkRate").value,
      customRatePct: $("customRate").value,
      customShipYen: $("customShip").value,
      customTransferYen: $("customTransfer").value
    },
    isCustom: state.isCustom,
    isManualPrice: Boolean(card.isManualPrice),
    fundaOverride: state.isCustom ? null : state.fundaOverrides[card.id] || null,
    customFundaRank: $("customFundaRank").value,
    thresholds: state.thresholds,
    fees: state.fees
  });
}

function render() {
  if (!state.thresholds || !state.fees || !state.cards.length) return;
  const r = evaluateCurrent();
  const vLabel = VERDICT_LABELS[r.finalObj.verdict] || "-";

  const badge = $("verdictBadge");
  badge.textContent = vLabel;
  badge.className = `verdict-badge verdict-${r.finalObj.verdict}`;
  $("subBadge").textContent = r.finalObj.sub;
  $("fundaPill").textContent = `F: ${r.funda.rank} ${r.funda.score}`;

  const alertHtml = [];
  r.alerts.slice(0, 2).forEach(a => {
    alertHtml.push(`<span class="alert-pill">${esc(a)}</span>`);
  });
  if (r.gates.length > 0) {
    alertHtml.push(`<span class="gate-reason">${esc(r.gates[0].msg)}</span>`);
  }
  $("alertPills").innerHTML = alertHtml.join("");

  $("kpiProfit10").textContent = fmtYen(r.profit10, true);
  $("kpiProfit10").className = `kpi-val ${r.profit10 >= 0 ? "pos" : "neg"}`;
  $("kpiTotalCost").textContent = `総コスト ${fmtYen(r.cTotal)}`;

  $("kpiRoi").textContent = `${r.roiPct >= 0 ? "+" : ""}${r.roiPct.toFixed(1)}%`;
  $("kpiRoi").className = `kpi-val ${r.roiPct >= 0 ? "pos" : "neg"}`;
  $("kpiMonthlyRoi").textContent = `約${r.monthlyRoiPct.toFixed(1)}%/月 (${r.holdMonths.toFixed(1)}ヶ月)`;

  $("kpiLoss9").textContent = fmtYen(r.loss9, true);
  $("kpiLoss9").className = `kpi-val ${r.loss9 >= 0 ? "pos" : "neg"}`;
  $("kpiLoss9Ratio").textContent = r.loss9 < 0 ? `総コスト比 -${(r.loss9Ratio * 100).toFixed(1)}%` : "黒字";

  $("cardMetaLine").textContent = state.isCustom
    ? "任意カード試算モード（鮮度ゲート解除中）"
    : `${r.card.code} / ${r.card.rarity} / ${r.card.set_name}（更新: ${r.card.price_updated_at}${r.card.is_dummy ? "・サンプル値" : ""}）`;

  const snkrLink = $("snkrdunkLink");
  if (snkrLink) {
    snkrLink.href = getSnkrdunkUrl(r.card);
    snkrLink.classList.toggle("hidden", state.isCustom && !r.card.name);
  }

  $("priceSourceNote").textContent = r.card.isManualPrice
    ? "手動上書き中（鮮度ゲート解除）"
    : r.card.isApiData
      ? "PokeInvest自動取得（24hキャッシュ）"
      : "店頭価格との差額";

  const isUnpriced = !state.isCustom && !r.card.isManualPrice && r.card.prices.psa10 === 0;
  $("unpricedHint").classList.toggle("hidden", !isUnpriced);
  $("apiAttribution").classList.toggle("hidden", !r.card.isApiData);
  $("btnFetchApi").classList.toggle("hidden", state.isCustom);

  const grades = [
    { key: "psa10", label: "PSA10" },
    { key: "psa9", label: "PSA9" },
    { key: "psa8", label: "PSA8" }
  ];
  $("priceTiles").innerHTML = grades
    .map(g => {
      const p = r.card.prices[g.key];
      const diff = p - r.buyPrice;
      return `<div class="tile">
        <div class="tile-grade">${g.label}</div>
        <div class="tile-price">${fmtYen(p)}</div>
        <div class="tile-diff ${diff >= 0 ? "pos" : "neg"}">差額 ${fmtYen(diff, true)}</div>
      </div>`;
    })
    .join("");

  renderChart(r.card);

  // Funda card
  $("fundaRankCircle").textContent = r.funda.rank;
  $("fundaScoreText").textContent = `${r.funda.score}点（基本${r.funda.baseScore} / タグ${r.funda.tagScore >= 0 ? "+" : ""}${r.funda.tagScore}）`;
  $("fundaHeadline").textContent = r.funda.headline || "-";
  $("fundaTags").innerHTML = r.funda.activeTags.length
    ? r.funda.activeTags
        .map(
          t =>
            `<span class="tag ${t.eff > 0 ? "tag-pos" : t.eff < 0 ? "tag-neg" : "tag-neu"}">${esc(t.label)} ${t.eff >= 0 ? "+" : ""}${t.eff}</span>`
        )
        .join("")
    : `<span class="muted">有効な材料タグなし</span>`;

  const axesEntries = Object.values(r.funda.axes);
  $("fundaAxes").innerHTML = axesEntries
    .map(
      ax => `
      <div class="axis-row" title="${esc(ax.evidence)}">
        <span>${esc(ax.label)}</span>
        <div class="bar-bg"><div class="bar-fill" style="width:${(ax.pts / ax.max) * 100}%"></div></div>
        <span style="text-align:right;font-weight:700;">${ax.pts}/${ax.max}</span>
      </div>`
    )
    .join("");

  $("fundaMeta").textContent = state.isCustom
    ? "任意試算のため5軸表示なし"
    : `最終確認: ${r.funda.checkedAt}${r.funda.isManual ? "（手動上書き中）" : ""}`;
  $("btnEditFunda").classList.toggle("hidden", state.isCustom);

  // Details
  const gateRows = [
    kv("テクニカル基本判定", VERDICT_LABELS[r.techVerdict]),
    kv("該当価格帯の買い基準", `利益${fmtYen(r.tier.min_profit_buy)}以上 / 月${r.tier.min_vol_buy}件以上`)
  ];
  if (r.gates.length) {
    r.gates.forEach(g => gateRows.push(kv(`ハードゲート (${g.code})`, `<span class="neg">${esc(g.msg)}</span>`)));
  } else {
    gateRows.push(kv("ハードゲート", `<span class="pos">全項目クリア</span>`));
  }
  gateRows.push(kv("注意フラグ（全件）", r.alerts.length ? esc(r.alerts.join(" / ")) : "なし"));
  $("gateDetailBox").innerHTML = gateRows.join("");

  $("liquidityBox").innerHTML = [
    kv("直近30日 合計販売数", `${r.card.volume_30d.total}件`),
    kv(
      "グレード別（10 / 9 / 8）",
      r.card.volume_30d.psa10 != null
        ? `${r.card.volume_30d.psa10} / ${r.card.volume_30d.psa9} / ${r.card.volume_30d.psa8}件`
        : "-"
    ),
    kv("平均売却日数目安", `約${r.card.avg_days_to_sell}日`),
    kv("直近30日トレンド", `${r.card.trend_30d_pct >= 0 ? "+" : ""}${r.card.trend_30d_pct}%`)
  ].join("");

  $("downsideBox").innerHTML = [
    kv("PSA10手取り（手数料・送料後）", fmtYen(r.net10)),
    kv("PSA9落ち損益 / 手取り", `${fmtYen(r.loss9, true)}（手取り ${fmtYen(r.net9)}）`),
    kv("PSA8落ち損益 / 手取り", `${fmtYen(r.loss8, true)}（手取り ${fmtYen(r.net8)}）`),
    kv("リスクリワード比", Number.isFinite(r.rrRatio) ? r.rrRatio.toFixed(2) : "∞"),
    kv(
      `下落ストレス（-${r.stressDropPct}%${r.isDowntrend ? "・下落トレンド適用" : ""}）`,
      `<span class="${r.stressProfit10 >= 0 ? "pos" : "neg"}">${fmtYen(r.stressProfit10, true)}</span>`
    ),
    kv(`最悪ストレス（全体-${r.tailDropPct}%時のPSA9損失）`, fmtYen(-r.tailLoss9))
  ].join("");

  $("refBox").innerHTML = [
    kv("公式Gem Rate（参考）", r.gemRate != null ? `${r.gemRate.toFixed(1)}%` : "-"),
    kv(
      "PSA総鑑定枚数（参考）",
      !state.isCustom && r.card.psa_pop.total > 0
        ? `${r.card.psa_pop.total.toLocaleString()}枚（30日+${r.card.psa_pop.growth_30d_pct}%）`
        : "-"
    ),
    kv("損益分岐PSA10率（参考）", r.breakEven != null ? `${r.breakEven.toFixed(1)}%` : "-")
  ].join("");

  // PSA plan notice
  let notice = "";
  if (r.card.prices.psa10 > r.plan.declared_limit_yen) {
    const recText = r.recPlan
      ? `「${esc(r.recPlan.label)}」以上を推奨`
      : "エクスプレス上限超（個別確認推奨）";
    notice = `<div class="notice">予想PSA10相場（${fmtYen(r.card.prices.psa10)}）が選択プラン上限（${fmtYen(r.plan.declared_limit_yen)}）を超えています。${recText}。</div>`;
  } else if (r.card.prices.psa10 >= r.plan.declared_limit_yen - r.declaredValueBufferYen) {
    notice = `<div class="notice">予想PSA10相場が申告上限に接近しています。アップチャージに注意してください。</div>`;
  }
  $("planNotice").innerHTML = notice;
  $("totalPsaFeeText").textContent = `鑑定諸経費合計: ${fmtYen(r.psaTotal)}（鑑定料 ${fmtYen(r.plan.fee_yen)} ＋ 付帯費用 ${fmtYen(r.psaTotal - r.plan.fee_yen)} / 予定${r.plan.business_days}営業日）`;

  renderHistory();
}

function formatAxisLabel(pt, range) {
  if (pt.date) {
    const [y, m, d] = pt.date.split("-");
    if (range === "1m" || range === "3m") return `${m}/${d}`;
    return `${y.slice(2)}/${m}/${d}`;
  }
  return pt.label || "";
}

function renderChart(card) {
  const canvas = $("trendChart");
  const fb = $("chartFallback");
  const meta = $("chartRangeMeta");
  const pts = sliceWeeklyHistory(card.history, state.range);

  if (typeof window.Chart === "undefined" || !pts || !pts.length) {
    canvas.classList.add("hidden");
    fb.classList.remove("hidden");
    fb.textContent =
      typeof window.Chart === "undefined"
        ? "オフライン等でChart.jsを読み込めませんでした（判定計算は利用可能です）。"
        : "任意カード試算中はグラフデータがありません。";
    if (meta) meta.textContent = "週次プロット（棒＝週間販売数）";
    if (state.chart) {
      state.chart.destroy();
      state.chart = null;
    }
    return;
  }

  canvas.classList.remove("hidden");
  fb.classList.add("hidden");
  if (meta) {
    const first = pts[0].date || pts[0].label;
    const last = pts[pts.length - 1].date || pts[pts.length - 1].label;
    meta.textContent = `週次プロット（${pts.length}週：${first} 〜 ${last}）`;
  }

  const dense = pts.length > 20;
  const pointRadius = dense ? 0 : 2.5;
  const labels = pts.map(p => formatAxisLabel(p, state.range));

  if (state.chart) state.chart.destroy();
  state.chart = new window.Chart(canvas.getContext("2d"), {
    data: {
      labels,
      datasets: [
        {
          type: "bar",
          label: "週間販売数",
          data: pts.map(p => p.volume),
          yAxisID: "y1",
          backgroundColor: "rgba(148,163,184,0.35)",
          borderRadius: dense ? 2 : 4,
          order: 4
        },
        {
          type: "line",
          label: "PSA10",
          data: pts.map(p => p.psa10),
          yAxisID: "y",
          borderColor: "#2563eb",
          backgroundColor: "#2563eb",
          tension: 0.2,
          pointRadius,
          pointHoverRadius: 4,
          borderWidth: 2,
          order: 1
        },
        {
          type: "line",
          label: "PSA9",
          data: pts.map(p => p.psa9),
          yAxisID: "y",
          borderColor: "#16a34a",
          backgroundColor: "#16a34a",
          tension: 0.2,
          pointRadius,
          pointHoverRadius: 4,
          borderWidth: 1.7,
          order: 2
        },
        {
          type: "line",
          label: "PSA8",
          data: pts.map(p => p.psa8),
          yAxisID: "y",
          borderColor: "#d97706",
          backgroundColor: "#d97706",
          tension: 0.2,
          pointRadius,
          pointHoverRadius: 4,
          borderWidth: 1.5,
          order: 3
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { position: "bottom", labels: { boxWidth: 10, font: { size: 10 } } },
        tooltip: {
          callbacks: {
            title: items => {
              const idx = items[0]?.dataIndex;
              const p = pts[idx];
              return p?.date ? `${p.date} 週` : items[0]?.label || "";
            },
            label: ctx => {
              const v = ctx.parsed.y;
              if (ctx.dataset.yAxisID === "y1") return `${ctx.dataset.label}: ${v}件`;
              return `${ctx.dataset.label}: ${fmtYen(v)}`;
            }
          }
        }
      },
      scales: {
        y: {
          position: "left",
          ticks: { font: { size: 10 }, callback: v => `${(v / 1000).toFixed(0)}k` }
        },
        y1: {
          position: "right",
          beginAtZero: true,
          grid: { drawOnChartArea: false },
          ticks: { stepSize: 1, font: { size: 10 } }
        },
        x: {
          ticks: {
            autoSkip: true,
            maxTicksLimit: dense ? 6 : 8,
            maxRotation: 0,
            font: { size: 10 }
          }
        }
      }
    }
  });
}

function renderHistory() {
  if (!state.history.length) {
    $("historyList").innerHTML = `<div class="muted" style="margin-top:6px;">保存された履歴はありません。</div>`;
    return;
  }
  $("historyList").innerHTML = state.history
    .slice(0, 10)
    .map(
      h => `
      <div class="hist-item">
        <b>${esc(h.name)}</b>（${esc(h.code)}） / <b>${esc(h.verdict)}（${esc(h.sub)}）</b><br>
        店頭 ${fmtYen(h.buyPrice)} / 10想定 ${fmtYen(h.profit10, true)} (${esc(h.roiPct)}%) / F:${esc(h.fundaRank)} ${esc(h.fundaScore)} / ${esc(h.at)}
      </div>`
    )
    .join("");
}

function syncOverrideInputs() {
  const ov = state.priceOverrides[state.selectedId] || {};
  $("ovPsa10").value = ov.psa10 ?? "";
  $("ovPsa9").value = ov.psa9 ?? "";
  $("ovPsa8").value = ov.psa8 ?? "";
}

function setApiStatus(msg, isError = false) {
  const el = $("apiFetchStatus");
  if (!el) return;
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.classList.remove("hidden");
  el.style.color = isError ? "var(--skip-fg)" : "var(--accent)";
  el.textContent = msg;
}

async function fetchCardFromApi(card, { force = false } = {}) {
  const proxyUrl = (state.apiSettings?.proxyUrl || "").trim().replace(/\/+$/, "");
  if (!proxyUrl) {
    if (force) {
      $("detailsSection").open = true;
      $("apiProxyUrl").scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => $("apiProxyUrl").focus(), 250);
      setApiStatus("先に詳細設定の「中継プロキシURL」を設定してください。", true);
    }
    return;
  }
  if (!navigator.onLine) {
    if (force) setApiStatus("オフラインのため取得できません（キャッシュ値を使用中）。", true);
    return;
  }
  if (!force && getCachedApiData(card.id)) return;
  if (state.fetchingCardId === card.id) return;

  state.fetchingCardId = card.id;
  $("btnFetchApi").disabled = true;
  setApiStatus("PokeInvest APIから最新相場を取得中...");

  try {
    const params = new URLSearchParams({ code: card.code || "", name: card.name || "" });
    const knownPiId = state.apiCache?.[card.id]?.pokeinvest_id || card.pokeinvest_id || "";
    if (knownPiId) params.set("pi_id", knownPiId);

    const res = await fetch(`${proxyUrl}/card?${params.toString()}`);
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    state.apiCache[card.id] = { ...data, fetchedAt: Date.now() };
    saveLS(LS_API_CACHE, state.apiCache);
    setApiStatus(
      `取得完了（1USD=${data.fx_usd_jpy}円換算 / ${data.matched_name || card.name}）`
    );
    if (state.selectedId === card.id) render();
  } catch (err) {
    setApiStatus(`取得失敗: ${err.message}`, true);
  } finally {
    state.fetchingCardId = null;
    $("btnFetchApi").disabled = false;
  }
}

function selectCard(id) {
  const card = state.cards.find(c => c.id === id);
  if (!card) return;
  state.isCustom = false;
  state.selectedId = card.id;
  $("customCardBox").classList.add("hidden");
  $("searchArea").classList.remove("hidden");
  $("btnCustom").textContent = "任意カード試算";
  $("searchInput").value = `${card.name} (${card.code})`;
  $("searchResults").style.display = "none";
  $("buyPrice").value = card.default_buy_price;
  $("fundaEditor").classList.add("hidden");
  setApiStatus("");
  syncOverrideInputs();
  render();

  // Auto-fetch on card select when proxy URL is configured and cache is missing/expired
  if (
    state.apiSettings?.proxyUrl &&
    state.apiSettings?.autoFetch &&
    !getCachedApiData(card.id) &&
    card.prices.psa10 === 0
  ) {
    fetchCardFromApi(card, { force: false });
  }
}

function openFundaEditor() {
  const card = state.cards.find(c => c.id === state.selectedId);
  if (!card) return;
  const f = calcFunda(card, state.thresholds, {
    override: state.fundaOverrides[card.id] || null
  });
  const rules = state.thresholds.funda_rules;
  $("fundaAxisInputs").innerHTML = Object.keys(rules.axis_points)
    .map(k => {
      const lv = f.axes[k].level;
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <span style="font-size:12px;">${esc(rules.axis_labels[k])}</span>
        <select data-axis="${k}" style="width:128px;padding:4px 6px;font-size:12px;">
          ${rules.axis_points[k]
            .map((pt, idx) => `<option value="${idx}" ${idx === lv ? "selected" : ""}>Lv${idx} (${pt}点)</option>`)
            .join("")}
        </select>
      </div>`;
    })
    .join("");
  $("fundaMemoInput").value = f.headline || "";
  $("fundaEditor").classList.remove("hidden");
}

function hydrateConfigUI() {
  const { fees, thresholds } = state;

  // PSA Plans
  $("psaPlanTitle").textContent = `PSA鑑定プラン・付帯費用（${fees.updated_at}目安）`;
  $("planSelect").innerHTML = fees.psa_plans
    .map(
      p =>
        `<option value="${esc(p.key)}" ${p.key === fees.default_psa_plan ? "selected" : ""}>${esc(p.label)}：${fmtYen(p.fee_yen)}（上限${p.declared_limit_yen / 10000}万 / ${p.business_days}営業日）</option>`
    )
    .join("");

  // Default extra fees from config/fees.json
  const extra = fees.default_extra_fees || {};
  $("feeInsurance").value = extra.insurance_and_return_yen ?? 0;
  $("feeAdmin").value = extra.admin_fee_yen ?? 0;
  $("feeOutbound").value = extra.outbound_and_supplies_yen ?? 0;

  // Channels from config/fees.json
  $("channelTitle").textContent = `販売チャネル・手数料（${fees.updated_at}目安）`;
  $("channelSelect").innerHTML = fees.channels
    .map(
      c =>
        `<option value="${esc(c.key)}" ${c.key === fees.default_channel ? "selected" : ""}>${esc(c.label)}</option>`
    )
    .join("");

  const snkr = fees.channels.find(c => c.key === "snkrdunk");
  if (snkr) {
    $("snkrdunkRate").value = snkr.fee_rate_pct;
    $("snkrdunkRateLabel").textContent = `スニダン販売手数料率（%・${snkr.fee_rate_note || ""}）`;
  }

  const customCh = fees.channels.find(c => c.key === "custom");
  if (customCh) {
    $("customRate").value = customCh.fee_rate_pct;
    $("customShip").value = customCh.ship_fee_yen;
    $("customTransfer").value = customCh.transfer_fee_rules?.[0]?.fee_yen ?? 0;
  }

  // Toggle channel boxes according to default_channel
  const activeChannelKey = $("channelSelect").value;
  $("snkrdunkBox").classList.toggle("hidden", activeChannelKey !== "snkrdunk");
  $("customFeeBox").classList.toggle("hidden", activeChannelKey !== "custom");

  // Custom funda rank options derived from config/thresholds.json
  const ranks = thresholds.funda_rules.ranks || [];
  $("customFundaRank").innerHTML = ranks
    .map((r, idx) => {
      const rep = getRepresentativeRankScore(r.rank, ranks);
      const selected = r.rank === "B" || (idx === 2 && !ranks.some(x => x.rank === "B"));
      return `<option value="${esc(r.rank)}" ${selected ? "selected" : ""}>${esc(r.rank)} (${rep}点目安)</option>`;
    })
    .join("");

  // Hydrate API settings UI
  $("apiProxyUrl").value = state.apiSettings?.proxyUrl || "";
  $("apiPriceFactor").value = state.apiSettings?.factor ?? 1.0;
  $("apiAutoFetch").checked = state.apiSettings?.autoFetch !== false;
}

function renderSearchResults(openDropdown = true) {
  const q = $("searchInput").value;
  const hits = filterCards(state.cards, { query: q, rarity: state.rarityFilter });
  const box = $("searchResults");
  const maxShow = 30;
  if (!hits.length) {
    box.innerHTML = `<div class="search-item muted">一致するカードがありません</div>`;
  } else {
    const header =
      hits.length > maxShow
        ? `<div class="search-meta-item">${hits.length}件中 上位${maxShow}件を表示（文字入力でさらに絞込）</div>`
        : `<div class="search-meta-item">${hits.length}件ヒット（登録全${state.cards.length}枚）</div>`;
    box.innerHTML =
      header +
      hits
        .slice(0, maxShow)
        .map(
          c =>
            `<div class="search-item" data-id="${esc(c.id)}"><b>${esc(c.name)}</b> <span class="muted">${esc(c.code)} / ${esc(c.rarity)} / ${esc(c.set_name)}</span></div>`
        )
        .join("");
    box.querySelectorAll(".search-item").forEach(el => {
      el.addEventListener("click", () => selectCard(el.dataset.id));
    });
  }
  if (openDropdown) box.style.display = "block";
}

function bindEvents() {
  // Search & Rarity Filters
  $("searchLabel").textContent = `型番・カード名で検索（登録 ${state.cards.length}枚）`;
  $("searchInput").addEventListener("input", () => renderSearchResults(true));
  $("searchInput").addEventListener("focus", () => {
    $("searchInput").select();
    renderSearchResults(true);
  });
  $("rarityFilters")
    .querySelectorAll(".pill-btn")
    .forEach(btn => {
      btn.addEventListener("click", () => {
        $("rarityFilters")
          .querySelectorAll(".pill-btn")
          .forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        state.rarityFilter = btn.dataset.rarity;
        $("searchInput").value = "";
        renderSearchResults(true);
      });
    });
  document.addEventListener("click", e => {
    if (!e.target.closest(".search-wrap")) $("searchResults").style.display = "none";
  });

  // Custom card mode toggle
  $("btnCustom").addEventListener("click", () => {
    state.isCustom = !state.isCustom;
    $("customCardBox").classList.toggle("hidden", !state.isCustom);
    $("searchArea").classList.toggle("hidden", state.isCustom);
    $("btnCustom").textContent = state.isCustom ? "リスト検索へ戻る" : "任意カード試算";
    render();
  });

  // Reactive inputs
  [
    "buyPrice",
    "customName",
    "customCode",
    "customP10",
    "customP9",
    "customP8",
    "customVol",
    "customDays",
    "customFundaRank",
    "planSelect",
    "feeInsurance",
    "feeAdmin",
    "feeOutbound",
    "snkrdunkRate",
    "customRate",
    "customShip",
    "customTransfer"
  ].forEach(id => $(id).addEventListener("input", render));

  $("channelSelect").addEventListener("change", () => {
    const k = $("channelSelect").value;
    $("snkrdunkBox").classList.toggle("hidden", k !== "snkrdunk");
    $("customFeeBox").classList.toggle("hidden", k !== "custom");
    render();
  });

  // Price override inputs
  [
    ["ovPsa10", "psa10"],
    ["ovPsa9", "psa9"],
    ["ovPsa8", "psa8"]
  ].forEach(([id, key]) => {
    $(id).addEventListener("input", () => {
      if (state.isCustom) return;
      const v = $(id).value.trim();
      state.priceOverrides[state.selectedId] = state.priceOverrides[state.selectedId] || {};
      if (v === "") delete state.priceOverrides[state.selectedId][key];
      else state.priceOverrides[state.selectedId][key] = Math.max(0, Number(v) || 0);
      render();
    });
  });

  $("btnResetOverride").addEventListener("click", () => {
    delete state.priceOverrides[state.selectedId];
    syncOverrideInputs();
    render();
  });
  $("btnJumpOverride").addEventListener("click", () => {
    $("detailsSection").open = true;
    $("ovPsa10").scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => $("ovPsa10").focus(), 250);
  });

  // Chart range tabs
  $("rangeTabs").querySelectorAll(".tab-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      $("rangeTabs").querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      state.range = btn.dataset.range;
      render();
    });
  });

  // Funda editor
  $("btnEditFunda").addEventListener("click", openFundaEditor);
  $("btnCancelFunda").addEventListener("click", () => $("fundaEditor").classList.add("hidden"));
  $("btnSaveFunda").addEventListener("click", () => {
    const axes = {};
    $("fundaAxisInputs")
      .querySelectorAll("select[data-axis]")
      .forEach(sel => {
        axes[sel.dataset.axis] = { level: Number(sel.value), confidence: "high" };
      });
    state.fundaOverrides[state.selectedId] = {
      axes,
      headline: $("fundaMemoInput").value.trim() || "手動評価"
    };
    saveLS(LS_FUNDA, state.fundaOverrides);
    $("fundaEditor").classList.add("hidden");
    render();
  });
  $("btnResetFunda").addEventListener("click", () => {
    delete state.fundaOverrides[state.selectedId];
    saveLS(LS_FUNDA, state.fundaOverrides);
    $("fundaEditor").classList.add("hidden");
    render();
  });

  // History & CSV
  $("btnSaveHistory").addEventListener("click", () => {
    const r = evaluateCurrent();
    state.history.unshift({
      at: new Date().toLocaleString("ja-JP"),
      code: r.card.code,
      name: r.card.name,
      buyPrice: r.buyPrice,
      psa10: r.card.prices.psa10,
      psa9: r.card.prices.psa9,
      profit10: r.profit10,
      roiPct: r.roiPct.toFixed(1),
      loss9: r.loss9,
      fundaRank: r.funda.rank,
      fundaScore: r.funda.score,
      verdict: VERDICT_LABELS[r.finalObj.verdict],
      sub: r.finalObj.sub
    });
    saveLS(LS_HIST, state.history);
    renderHistory();
  });

  $("btnClearHistory").addEventListener("click", () => {
    state.history = [];
    saveLS(LS_HIST, state.history);
    renderHistory();
  });

  $("btnExportCsv").addEventListener("click", () => {
    if (!state.history.length) return;
    const csv = buildHistoryCsv(state.history);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    a.download = `pokeca_history_${todayStr()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // On-demand API fetch & settings
  $("btnFetchApi").addEventListener("click", () => {
    if (state.isCustom) return;
    const card = state.cards.find(c => c.id === state.selectedId);
    if (card) fetchCardFromApi(card, { force: true });
  });
  $("btnSaveApiSettings").addEventListener("click", () => {
    state.apiSettings = {
      proxyUrl: $("apiProxyUrl").value.trim().replace(/\/+$/, ""),
      factor: Math.max(0.5, Math.min(1.5, Number($("apiPriceFactor").value) || 1.0)),
      autoFetch: $("apiAutoFetch").checked
    };
    saveLS(LS_API_SETTINGS, state.apiSettings);
    $("apiSettingsNote").textContent = "保存しました";
    render();
  });
  $("btnClearApiCache").addEventListener("click", () => {
    state.apiCache = {};
    saveLS(LS_API_CACHE, state.apiCache);
    $("apiSettingsNote").textContent = "キャッシュを消去しました";
    setApiStatus("");
    render();
  });

  // Help modal
  $("btnHelp").addEventListener("click", () => $("helpModal").classList.add("open"));
  $("btnCloseHelp").addEventListener("click", () => $("helpModal").classList.remove("open"));
  $("helpModal").addEventListener("click", e => {
    if (e.target.id === "helpModal") $("helpModal").classList.remove("open");
  });

  // PWA install prompt button (inside Help modal when supported)
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    $("pwaInstallWrap").classList.remove("hidden");
  });
  $("btnInstallPwa").addEventListener("click", async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    $("pwaInstallWrap").classList.add("hidden");
  });

  // Force refresh button inside Help modal (clears SW caches and reloads)
  const reloadBtn = $("btnForceReload");
  if (reloadBtn) {
    reloadBtn.addEventListener("click", async () => {
      reloadBtn.disabled = true;
      reloadBtn.textContent = "更新中...";
      try {
        if ("caches" in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map(k => caches.delete(k)));
        }
        if ("serviceWorker" in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map(r => r.update().catch(() => null)));
        }
      } finally {
        location.reload();
      }
    });
  }

  // Offline / Online indicator
  const syncOnlineStatus = () => {
    $("offlinePill").classList.toggle("hidden", navigator.onLine);
  };
  window.addEventListener("online", syncOnlineStatus);
  window.addEventListener("offline", syncOnlineStatus);
  syncOnlineStatus();
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController && !reloading) {
        reloading = true;
        location.reload();
      }
    });
    const reg = await navigator.serviceWorker.register("./sw.js", {
      scope: "./",
      updateViaCache: "none"
    });
    reg.update().catch(() => null);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        reg.update().catch(() => null);
      }
    });
  } catch {
    // Non-fatal in unsupported local environments
  }
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} の読み込みに失敗 (${res.status})`);
  return res.json();
}

async function init() {
  registerServiceWorker();
  try {
    const [thresholds, fees, cardsData] = await Promise.all([
      fetchJson("./config/thresholds.json"),
      fetchJson("./config/fees.json"),
      fetchJson("./data/cards.json")
    ]);
    state.thresholds = thresholds;
    state.fees = fees;
    state.cards = cardsData.cards || [];
    state.cardsMeta = cardsData.meta || null;

    if (!state.cards.length) {
      throw new Error("data/cards.json にカードデータがありません。");
    }

    hydrateConfigUI();
    bindEvents();
    selectCard(state.cards[0].id);

    // Re-render chart once async Chart.js finishes loading
    const chartScript = $("chartjsScript");
    if (chartScript && typeof window.Chart === "undefined") {
      chartScript.addEventListener("load", () => {
        if (state.thresholds && state.cards.length) {
          renderChart(getEffectiveCard());
        }
      });
    }
  } catch (err) {
    const box = $("loadError");
    box.classList.remove("hidden");
    box.innerHTML = `<b>設定・データの読み込みに失敗しました。</b><br>${esc(err.message)}<br><span class="muted">file:// 直開きではブラウザ制限によりJSONを読み込めません。ローカルHTTPサーバー（例: <code>python -m http.server 8000</code>）経由で開いてください。</span>`;
  }
}

init();
