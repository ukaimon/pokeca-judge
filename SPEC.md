# ポケカ店頭判定アプリ 仕様書 (Phase 1)

## 1. 目的と前提
- 店頭ショーケース前でスマホから約30秒以内に「買い / 検討 / 見送り」を判定するPWA Webアプリ。
- **前提運用**: ユーザー自身がカードを目視し「PSA10を狙えそう」と判断した個体のみを入力する。
- **不要な機能**: 推定10確率入力、検品減点トグル、Gem Rate余裕度による判定・足切りは実装しない。
- **構成方針**: 素のHTML/CSS/JS + 外部JSON + PWA（データ取得バッチはPhase 2で追加）。

## 2. 推奨フォルダ構成
pokeca-judge/
├── SPEC.md
├── index.html
├── manifest.json
├── sw.js
├── config/
│   ├── thresholds.json
│   └── fees.json
├── data/
│   └── cards.json
└── src/
    ├── calc.js
    └── app.js

## 3. UI要件（スマホファースト / 最大幅430px / 白ベース）
- 配色: 背景 `#f4f6f9`、カード `#ffffff`、枠 `#e5e9f0`。
- **スティッキー上部判定バナー**:
  - 最終判定バッジ（`買い` / `検討` / `見送り`）
  - サブバッジ（例: `最優先買い` / `押し目検討` / `価格待ち`）
  - ファンダランクピル（例: `F: S 83`）
  - 注意フラグピル（最大2個表示: `データ古` / `上限注意` / `急騰過熱` / `Pop急増` / `ファンダ要確認` / `少サンプル`）
  - 3カラム主要数値: `PSA10想定利益` / `ROI (月利目安)` / `PSA9損益`
  - ハードゲート該当時は理由コードを1行表示
- **入力エリア**: 型番・カード名インクリメンタルサーチ、店頭購入価格入力、リスト外の任意カード試算。
- **PSA 10 / 9 / 8 販売価格タイル**: グレード別相場と店頭価格との差額。
- **2軸複合グラフ (Chart.js)**: 左軸=PSA 10/9/8 価格推移折れ線、右軸=週間販売数棒グラフ（週次プロット）。`1M / 3M / 6M / 1年 / 全期間` 切替（オフライン等でChart.js未読込時は代替表示）。
- **ファンダメンタル評価カード**: ランク・総合点・1行ヘッドライン・材料タグ（有効期限付き）・5軸コンパクト横棒グラフ。`[編集]` で手動上書き可（`localStorage` 保存）。
- **折りたたみ「詳細・リスク・売れ行きを見る」**:
  - 売れ行き・流動性（直近30日合計販売数、グレード別販売数、平均売却日数）
  - ダウンサイド試算（PSA9 / PSA8落ち損益、リスクリワード比）
  - 下落ストレス耐性（通常 -15% / 下落トレンド時 -25% のPSA10想定損益、最悪 -25% 時のPSA9損失）
  - 参考値（判定不使用）: 公式Gem Rate、総鑑定枚数、損益分岐PSA10率
  - 相場価格の手動上書き（入力時はデータ鮮度ゲートを解除）
  - PSA料金プラン選択（推奨プラン警告含む）・付帯費用入力（按分調整用）・販売チャネル切替
  - 判定履歴の保存 (`localStorage`) と CSVエクスポート（UTF-8 BOM付き）
- **右上の「?」ヘルプモーダル**: 各指標と計算式の簡易説明。

## 4. 費用・手数料テーブル（2026年12月時点目安 / `config/fees.json`）
- PSA Japan（税込/1枚）: bulk 3,980円（上限8万円・90営業日・会員15枚〜）、value 4,980円（8万円・75営業日）、standard 9,980円（15万円・60営業日）、priority 11,980円（25万円・45営業日）、express 29,980円（40万円・25営業日）。
- 付帯費用目安: 保険料・返送料 1,900円〜（1〜8枚）、事務手数料 550円、往路送料・梱包材は別途実費（複数枚まとめ出し時は1枚あたりに按分入力可）。バリュー1枚出し参考合計 7,430円（+往路送料・梱包材）。
- 販売チャネル目安: snkrdunk（9.5%、会員ランクにより7.0〜9.0%へ変更可、送料240円、振込200円/3万円以上300円）、mercari（10.0%、ネコポス基準210円、振込200円）、custom（任意入力）。

## 5. 計算式（`src/calc.js`）
- 手取り(g) = Math.round(V_g * (1 - fee_rate) - ship_fee - transfer_fee(V_g))
  - スニダン振込手数料: V_g >= 30000 のとき 300円、それ以外 200円
- 総コスト C_total = C_buy + C_psa_total（鑑定料 + 保険・返送料按分 + 事務手数料按分 + 往路送料・梱包材）
- PSA10想定利益 profit_10 = 手取り(10) - C_total
- PSA10想定ROI roi_pct = C_total > 0 ? (profit_10 / C_total) * 100 : 0
- 想定拘束月数 hold_months = (psa_business_days / 20) + (avg_days_to_sell / 30)
- 月利換算ROI monthly_roi_pct = hold_months > 0 ? roi_pct / hold_months : 0
- PSA9ダウンサイド loss_9 = 手取り(9) - C_total（損失額 abs_loss_9 = Math.max(0, -loss_9)）
- PSA9損失率 loss_9_ratio = C_total > 0 ? abs_loss_9 / C_total : 0
- リスクリワード比 rr_ratio = abs_loss_9 > 0 ? profit_10 / abs_loss_9 : Infinity
- 下落ストレス耐性（d = 直近30日 <= -10% の下落トレンド時は25%、それ以外は15%）:
  - stress_profit_10 = 手取り(V_10 * (1 - d)) - C_total
- 最悪ストレス耐性（全体 -25% 時のPSA9損失額）:
  - tail_loss_9 = Math.max(0, C_total - 手取り(V_9 * (1 - tail_stress_drop_pct/100)))
- 参考値（判定には不使用）:
  - 公式Gem Rate = pop_total > 0 ? (pop_10 / pop_total) * 100 : null
  - 損益分岐PSA10率 = (手取り(10) > 手取り(9)) ? ((C_total - 手取り(9)) / (手取り(10) - 手取り(9))) * 100 : null

## 6. 判定ロジック（4段階 / `config/thresholds.json`）
1. **ハードゲート**: 1つでも該当したら即 `skip`（理由コードを保存）。
   - `STALE_DATA`: 最終更新から14日超（価格手動上書き・任意カード試算時は解除）
   - `LOW_PROFIT`: profit_10 < 価格帯別 min_profit_consider
   - `LOW_LIQUIDITY`: 直近30日販売数 < 価格帯別 min_vol_gate
   - `HIGH_DOWNSIDE`: loss_9_ratio > max_psa9_loss_ratio または abs_loss_9 > max_psa9_loss_yen
   - `TAIL_RISK`: tail_loss_9 > max_psa9_loss_yen * tail_stress_loss_multiplier
2. **テクニカル基本判定**: 全「買い」条件クリアで `buy`、それ以外で全「検討」条件クリアで `consider`、いずれか割れで `skip`。
3. **ファンダ掛け合わせ**: `funda_matrix[tech_verdict][funda_rank]` で最終判定・サブバッジ決定。
4. **注意フラグ**: `データ古` / `上限注意` / `急騰過熱` / `Pop急増` / `ファンダ要確認` / `少サンプル` の優先順で最大2個をバナー表示。

## 7. ファンダメンタル採点ルール
- 基本5軸（100点満点）:
  - ip_popularity (25点): [0, 8, 17, 25]
  - card_prestige (20点): [0, 7, 14, 20]
  - catalyst (25点): [0, 8, 17, 25]
  - overseas (15点): [0, 5, 10, 15]
  - supply_safety (15点): [0, 5, 10, 15]
- 材料タグ: base_points * source_weight（official=1.0 / primary_data=0.7 / secondary=0.4 / rumor=0.0）。
  - `expires_at` を過ぎたタグは自動除外。
  - タグ合計は -20〜+20 にclamp後、Math.round。総合点は 0〜100 にclamp。
- ランク: S (80〜100) / A (65〜79) / B (45〜64) / C (0〜44)。
- 手動上書き値は `localStorage` に別保持し、JSON更新で消えないようにする。