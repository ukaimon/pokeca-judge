/**
 * ポケカ店頭判定アプリ 計算・判定エンジン (Pure ES Module)
 * - DOM / ブラウザAPI非依存
 * - しきい値・料金テーブルはすべて引数 (thresholds / fees) から受け取り、直書きしない
 * - 推定10 / 検品減点 / Gem Rate余裕度による判定・足切りは行わない
 */

export function todayStr(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function daysSince(dateStr, now = new Date()) {
  if (!dateStr || typeof dateStr !== "string") return 999;
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(n => !Number.isFinite(n))) return 999;
  const [y, m, d] = parts;
  const a = new Date(y, m - 1, d);
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((b - a) / 86400000);
}

export function fmtYen(n, sign = false) {
  if (!Number.isFinite(n)) return "-";
  const abs = Math.round(Math.abs(n)).toLocaleString("ja-JP");
  if (n < 0) return `-${abs}円`;
  return `${sign && n > 0 ? `+${abs}` : abs}円`;
}

export function getActiveProfile(thresholds) {
  const key = thresholds?.active_profile;
  const profile = thresholds?.profiles?.[key];
  if (!profile) {
    throw new Error(`Invalid active_profile in thresholds.json: ${key}`);
  }
  return profile;
}

export function getTransferFee(channel, price, customTransferFee = null) {
  if (!channel) return 0;
  if (channel.key === "custom" && customTransferFee != null) {
    return Math.max(0, Number(customTransferFee) || 0);
  }
  const rules = [...(channel.transfer_fee_rules || [])].sort(
    (a, b) => (b.min_price ?? 0) - (a.min_price ?? 0)
  );
  for (const r of rules) {
    if (price >= (r.min_price ?? 0)) return Number(r.fee_yen) || 0;
  }
  return 0;
}

export function calcNetProceeds(price, { channel, feeRatePct, shipFeeYen, customTransferFee = null }) {
  const p = Math.max(0, Number(price) || 0);
  const feeRate = Math.max(0, Number(feeRatePct) || 0) / 100;
  const shipFee = Math.max(0, Number(shipFeeYen) || 0);
  const transferFee = getTransferFee(channel, p, customTransferFee);
  return Math.round(p * (1 - feeRate) - shipFee - transferFee);
}

export function getRepresentativeRankScore(rankKey, ranks) {
  const sorted = [...(ranks || [])].sort((a, b) => b.min - a.min);
  const idx = sorted.findIndex(r => r.rank === rankKey);
  if (idx === -1) return 50;
  const minVal = sorted[idx].min;
  const maxVal = idx === 0 ? 100 : sorted[idx - 1].min - 1;
  return Math.round((minVal + maxVal) / 2);
}

export function calcFunda(card, thresholds, options = {}) {
  const {
    isCustom = false,
    customRank = null,
    override = null,
    now = new Date()
  } = options;

  const profile = getActiveProfile(thresholds);
  const rules = thresholds.funda_rules;
  const today = todayStr(now);

  if (isCustom) {
    const rankList = rules.ranks || [];
    const fallbackRank = rankList[Math.min(2, Math.max(0, rankList.length - 1))]?.rank || "B";
    const rank = customRank || fallbackRank;
    const repScore = getRepresentativeRankScore(rank, rankList);
    return {
      score: repScore,
      rank,
      baseScore: repScore,
      tagScore: 0,
      headline: "任意試算ランク指定",
      axes: {},
      activeTags: [],
      needsReview: false,
      isManual: true,
      checkedAt: today
    };
  }

  const cardFunda = card.funda || { axes: {}, tags: [], headline: "", checked_at: null };
  const srcAxes = override?.axes || cardFunda.axes || {};
  let baseScore = 0;
  let hasLow = false;
  const axesOut = {};

  for (const k of Object.keys(rules.axis_points)) {
    const ptsArr = rules.axis_points[k];
    const ax = srcAxes[k] || { level: 1, confidence: "low" };
    const maxLevel = ptsArr.length - 1;
    const lv = Math.max(0, Math.min(maxLevel, Number(ax.level ?? 1)));
    const pts = ptsArr[lv];
    baseScore += pts;
    if (!override && ax.confidence === "low") hasLow = true;
    axesOut[k] = {
      label: rules.axis_labels[k] || k,
      level: lv,
      pts,
      max: ptsArr[maxLevel],
      confidence: ax.confidence || "medium",
      evidence: ax.evidence || ""
    };
  }

  let rawTag = 0;
  const activeTags = [];
  for (const t of cardFunda.tags || []) {
    if (t.expires_at && t.expires_at < today) continue;
    const w = rules.source_weights[t.source_type] ?? 0;
    const eff = (Number(t.base_points) || 0) * w;
    rawTag += eff;
    activeTags.push({ ...t, eff: Math.round(eff) });
  }

  const clampedTag = Math.round(
    Math.max(rules.tag_clamp.min, Math.min(rules.tag_clamp.max, rawTag))
  );
  const score = Math.max(0, Math.min(100, baseScore + clampedTag));
  const sortedRanks = [...rules.ranks].sort((a, b) => b.min - a.min);
  const rankObj = sortedRanks.find(r => score >= r.min) || sortedRanks[sortedRanks.length - 1];
  const staleDays = daysSince(cardFunda.checked_at, now);
  const needsReview = !override && (hasLow || staleDays > profile.alerts.funda_stale_days);

  return {
    score,
    rank: rankObj.rank,
    baseScore,
    tagScore: clampedTag,
    headline: override ? override.headline : cardFunda.headline,
    axes: axesOut,
    activeTags,
    needsReview,
    isManual: Boolean(override),
    checkedAt: cardFunda.checked_at
  };
}

export function evaluateCard({
  card,
  buyPrice,
  psaPlanKey,
  extraFees = null,
  channelKey,
  channelOverrides = {},
  isCustom = false,
  isManualPrice = false,
  fundaOverride = null,
  customFundaRank = null,
  thresholds,
  fees,
  now = new Date()
}) {
  const cfg = getActiveProfile(thresholds);
  const cleanBuyPrice = Math.max(0, Number(buyPrice) || 0);

  const plan =
    fees.psa_plans.find(p => p.key === psaPlanKey) ||
    fees.psa_plans.find(p => p.key === fees.default_psa_plan) ||
    fees.psa_plans[0];

  const defaults = fees.default_extra_fees || {};
  const extraIns = Math.max(0, Number(extraFees?.insurance_and_return_yen ?? defaults.insurance_and_return_yen ?? 0) || 0);
  const extraAdm = Math.max(0, Number(extraFees?.admin_fee_yen ?? defaults.admin_fee_yen ?? 0) || 0);
  const extraOut = Math.max(0, Number(extraFees?.outbound_and_supplies_yen ?? defaults.outbound_and_supplies_yen ?? 0) || 0);
  const psaTotal = plan.fee_yen + extraIns + extraAdm + extraOut;
  const cTotal = cleanBuyPrice + psaTotal;

  const ch =
    fees.channels.find(c => c.key === channelKey) ||
    fees.channels.find(c => c.key === fees.default_channel) ||
    fees.channels[0];

  const feeRatePct =
    ch.key === "snkrdunk" && channelOverrides.snkrdunkRatePct != null
      ? Number(channelOverrides.snkrdunkRatePct)
      : ch.key === "custom" && channelOverrides.customRatePct != null
        ? Number(channelOverrides.customRatePct)
        : ch.fee_rate_pct;

  const shipFeeYen =
    ch.key === "custom" && channelOverrides.customShipYen != null
      ? Number(channelOverrides.customShipYen)
      : ch.ship_fee_yen;

  const customTransferFee =
    ch.key === "custom" && channelOverrides.customTransferYen != null
      ? Number(channelOverrides.customTransferYen)
      : null;

  const netOf = (price) =>
    calcNetProceeds(price, { channel: ch, feeRatePct, shipFeeYen, customTransferFee });

  const p10 = Math.max(0, Number(card.prices?.psa10) || 0);
  const p9 = Math.max(0, Number(card.prices?.psa9) || 0);
  const p8 = Math.max(0, Number(card.prices?.psa8) || 0);

  const net10 = netOf(p10);
  const net9 = netOf(p9);
  const net8 = netOf(p8);

  const profit10 = net10 - cTotal;
  const roiPct = cTotal > 0 ? (profit10 / cTotal) * 100 : 0;
  const avgDaysToSell = Math.max(0, Number(card.avg_days_to_sell) || 0);
  const holdMonths = plan.business_days / 20 + avgDaysToSell / 30;
  const monthlyRoiPct = holdMonths > 0 ? roiPct / holdMonths : 0;

  const loss9 = net9 - cTotal;
  const loss8 = net8 - cTotal;
  const absLoss9 = Math.max(0, -loss9);
  const loss9Ratio = cTotal > 0 ? absLoss9 / cTotal : 0;
  const rrRatio = absLoss9 > 0 ? profit10 / absLoss9 : Infinity;

  const trend30dPct = Number(card.trend_30d_pct) || 0;
  const isDowntrend = trend30dPct <= cfg.alerts.downtrend_30d_pct;
  const stressDropPct = isDowntrend
    ? cfg.buy.stress_drop_pct_downtrend
    : cfg.buy.stress_drop_pct;
  const stressProfit10 = netOf(p10 * (1 - stressDropPct / 100)) - cTotal;

  const tailDropPct = cfg.hard_gates.tail_stress_drop_pct;
  const tailLoss9 = Math.max(0, cTotal - netOf(p9 * (1 - tailDropPct / 100)));

  const tier =
    cfg.price_tiers.find(t => t.max_price === null || cleanBuyPrice <= t.max_price) ||
    cfg.price_tiers[cfg.price_tiers.length - 1];

  const staleDays = daysSince(card.price_updated_at, now);
  const isStale = !isCustom && !isManualPrice && staleDays > cfg.stale_days_max;
  const volTotal = Math.max(0, Number(card.volume_30d?.total) || 0);

  // Step 1: Hard Gates
  const gates = [];
  if (isStale) {
    gates.push({ code: "STALE_DATA", msg: `データ更新から${staleDays}日経過` });
  }
  if (profit10 < tier.min_profit_consider) {
    gates.push({
      code: "LOW_PROFIT",
      msg: `PSA10想定利益不足（基準${fmtYen(tier.min_profit_consider)}以上）`
    });
  }
  if (volTotal < tier.min_vol_gate) {
    gates.push({
      code: "LOW_LIQUIDITY",
      msg: `30日販売数不足（基準${tier.min_vol_gate}件以上）`
    });
  }
  if (
    loss9Ratio > cfg.hard_gates.max_psa9_loss_ratio ||
    absLoss9 > cfg.hard_gates.max_psa9_loss_yen
  ) {
    gates.push({
      code: "HIGH_DOWNSIDE",
      msg: `PSA9損失超過（${fmtYen(-absLoss9)} / ${(loss9Ratio * 100).toFixed(1)}%）`
    });
  }
  if (tailLoss9 > cfg.hard_gates.max_psa9_loss_yen * cfg.hard_gates.tail_stress_loss_multiplier) {
    gates.push({
      code: "TAIL_RISK",
      msg: `全体-${tailDropPct}%時のPSA9損失超過（${fmtYen(-tailLoss9)}）`
    });
  }

  // Step 2: Technical Verdict
  let techVerdict = "skip";
  if (gates.length === 0) {
    const passBuy =
      profit10 >= tier.min_profit_buy &&
      volTotal >= tier.min_vol_buy &&
      roiPct >= cfg.buy.min_roi_pct &&
      monthlyRoiPct >= cfg.buy.min_monthly_roi_pct &&
      loss9Ratio <= cfg.buy.max_psa9_loss_ratio &&
      absLoss9 <= cfg.buy.max_psa9_loss_yen &&
      rrRatio >= cfg.buy.min_risk_reward &&
      stressProfit10 >= cfg.buy.min_stress_profit_yen;

    const passConsider =
      profit10 >= tier.min_profit_consider &&
      volTotal >= tier.min_vol_gate &&
      roiPct >= cfg.consider.min_roi_pct &&
      monthlyRoiPct >= cfg.consider.min_monthly_roi_pct &&
      loss9Ratio <= cfg.consider.max_psa9_loss_ratio &&
      absLoss9 <= cfg.consider.max_psa9_loss_yen &&
      rrRatio >= cfg.consider.min_risk_reward &&
      stressProfit10 >= cTotal * cfg.consider.min_stress_profit_ratio;

    techVerdict = passBuy ? "buy" : passConsider ? "consider" : "skip";
  }

  // Step 3: Funda Matrix
  const funda = calcFunda(card, thresholds, {
    isCustom,
    customRank: customFundaRank,
    override: fundaOverride,
    now
  });
  const finalObj = thresholds.funda_matrix[techVerdict][funda.rank];

  // Step 4: Alerts (priority order per SPEC.md)
  const popTotal = Number(card.psa_pop?.total) || 0;
  const pop10 = Number(card.psa_pop?.psa10) || 0;
  const popGrowth30d = Number(card.psa_pop?.growth_30d_pct) || 0;

  const alerts = [];
  if (isStale) alerts.push("データ古");
  if (p10 >= plan.declared_limit_yen - cfg.alerts.declared_value_buffer_yen) {
    alerts.push("上限注意");
  }
  if (!isCustom && trend30dPct > cfg.alerts.price_surge_30d_pct) {
    alerts.push("急騰過熱");
  }
  if (!isCustom && popGrowth30d > cfg.alerts.pop_growth_30d_pct) {
    alerts.push("Pop急増");
  }
  if (!isCustom && funda.needsReview) {
    alerts.push("ファンダ要確認");
  }
  if (!isCustom && popTotal > 0 && popTotal < cfg.alerts.pop_low_sample_total) {
    alerts.push("少サンプル");
  }

  // Reference values ONLY (strictly NOT used in judgment)
  const gemRate = !isCustom && popTotal > 0 ? (pop10 / popTotal) * 100 : null;
  const breakEven = net10 > net9 ? ((cTotal - net9) / (net10 - net9)) * 100 : null;

  // Recommended PSA Plan (single-card eligible plans)
  const recPlan = fees.psa_plans
    .filter(p => (p.min_qty ?? 1) <= 1)
    .find(p => p.declared_limit_yen >= p10) || null;

  return {
    card,
    buyPrice: cleanBuyPrice,
    plan,
    psaTotal,
    cTotal,
    ch,
    feeRatePct,
    shipFeeYen,
    net10,
    net9,
    net8,
    profit10,
    roiPct,
    holdMonths,
    monthlyRoiPct,
    loss9,
    loss8,
    absLoss9,
    loss9Ratio,
    rrRatio,
    isDowntrend,
    stressDropPct,
    stressProfit10,
    tailDropPct,
    tailLoss9,
    tier,
    staleDays,
    isStale,
    gates,
    techVerdict,
    funda,
    finalObj,
    alerts,
    gemRate,
    breakEven,
    recPlan,
    declaredValueBufferYen: cfg.alerts.declared_value_buffer_yen
  };
}

export const HISTORY_RANGE_WEEKS = {
  "1m": 5,
  "3m": 13,
  "6m": 26,
  "1y": 52,
  all: null
};

export function sliceWeeklyHistory(history, range = "1m") {
  if (!history) return null;
  if (Array.isArray(history.weekly) && history.weekly.length > 0) {
    const count = HISTORY_RANGE_WEEKS[range];
    if (count == null || history.weekly.length <= count) {
      return history.weekly;
    }
    return history.weekly.slice(-count);
  }
  if (Array.isArray(history[range]) && history[range].length > 0) {
    return history[range];
  }
  return null;
}

export function normalizeSearchText(str) {
  return String(str ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u3041-\u3096]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60))
    .replace(/\s+/g, "");
}

export function getSnkrdunkUrl(card) {
  if (
    card?.snkrdunk_url &&
    /^https?:\/\//i.test(card.snkrdunk_url) &&
    !card.snkrdunk_url.includes("/search/result")
  ) {
    return card.snkrdunk_url;
  }
  const code = String(card?.code || "").trim();
  const numMatch = code.match(/\d+\/\d+/);
  const queryCode = numMatch ? numMatch[0] : code;
  const kw = `${card?.name || ""} ${queryCode}`.trim();
  return `https://snkrdunk.com/search?keywords=${encodeURIComponent(kw)}`;
}

export function filterCards(cards, { query = "", rarity = "ALL" } = {}) {
  const q = normalizeSearchText(query);
  const majorRarities = new Set(["SAR", "SR", "PROMO", "プロモ"]);
  return (cards || []).filter(c => {
    const r = String(c.rarity || "").toUpperCase();
    if (rarity === "PROMO") {
      if (r !== "PROMO" && c.rarity !== "プロモ") return false;
    } else if (rarity === "OTHER") {
      if (majorRarities.has(r) || majorRarities.has(c.rarity)) return false;
    } else if (rarity !== "ALL") {
      if (r !== rarity) return false;
    }
    if (!q) return true;
    const hay = normalizeSearchText(`${c.code}${c.name}${c.rarity}${c.set_name}`);
    return hay.includes(q);
  });
}

export function buildHistoryCsv(history) {
  const headers = [
    "日時",
    "型番",
    "カード名",
    "店頭価格",
    "PSA10相場",
    "PSA9相場",
    "PSA10想定利益",
    "ROI%",
    "PSA9損益",
    "ファンダランク",
    "ファンダ点",
    "判定",
    "サブバッジ"
  ];
  const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = (history || []).map(h =>
    [
      h.at,
      h.code,
      h.name,
      h.buyPrice,
      h.psa10,
      h.psa9,
      h.profit10,
      h.roiPct,
      h.loss9,
      h.fundaRank,
      h.fundaScore,
      h.verdict,
      h.sub
    ]
      .map(q)
      .join(",")
  );
  return "\uFEFF" + [headers.map(q).join(","), ...rows].join("\r\n");
}
