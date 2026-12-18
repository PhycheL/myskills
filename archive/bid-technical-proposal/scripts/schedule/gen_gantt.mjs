#!/usr/bin/env node
/**
 * 投标文件项目实施进度通用甘特图生成器（单源驱动自 schedule-data.json）。
 *
 * 特性：
 * - 任意工期与跨年自适应：支持任意起始月份、总月数、真实公历各月周数（month_weeks，如全年 52 周）或统一每周划分（默认每月 4 周；超长跨度可设 weeks_per_month=1 按月绘制）；
 * - 兼容招标指定进度节点（node_source="rfp"，默认）与自设计进度节点（node_source="self"）及无节点场景；
 * - 纯白底黑白/灰度出版级扁平 SVG（仅 rect / line / polygon / text，无 pattern / clipPath / filter / transform），
 *   图内不含图题与图号，天然兼容 export-html-to-svg.mjs → Visio (.vsdx) 转换；
 * - 内置 Playwright 实测几何自检（画布越界、左栏文字贴线、节点标签框内边距、底部说明列间距与 A4 排版高度 <= 850px）。
 *
 * 用法：
 *   node gen_gantt.mjs <schedule-data.json> <输出.html> [--png <输出.png>] [--no-png] [--allow-milestones] [--node-label <名称>]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchBrowser } from '../figure/lib/launch-browser.mjs';

if (!process.env.FIGURE_PLAYWRIGHT_DIR) {
  for (const cand of [path.join(os.tmpdir(), 'figure-playwright'), '/tmp/figure-playwright']) {
    if (fs.existsSync(cand)) {
      process.env.FIGURE_PLAYWRIGHT_DIR = cand;
      break;
    }
  }
}

function usage() {
  console.error(
    '用法：node gen_gantt.mjs <schedule-data.json> <输出.html> [--png <输出.png>] [--no-png] [--allow-milestones] [--node-label <名称>]'
  );
  process.exit(2);
}

function parseArgs(argv) {
  const pos = [];
  let pngPath = '';
  let noPng = false;
  let allowMilestones = false;
  let nodeLabelOverride = '';
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--png') {
      pngPath = argv[++i] || '';
      if (!pngPath) usage();
    } else if (a === '--no-png') {
      noPng = true;
    } else if (a === '--allow-milestones') {
      allowMilestones = true;
    } else if (a === '--node-label') {
      nodeLabelOverride = argv[++i] || '';
      if (!nodeLabelOverride) usage();
    } else if (a === '-h' || a === '--help') {
      usage();
    } else if (a.startsWith('-')) {
      console.error(`未知选项：${a}`);
      usage();
    } else {
      pos.push(a);
    }
  }
  if (pos.length < 2) usage();
  const dataPath = path.resolve(pos[0]);
  const htmlPath = path.resolve(pos[1]);
  const resolvedPng = noPng
    ? ''
    : path.resolve(pngPath || htmlPath.replace(/\.html?$/i, '.png'));
  return { dataPath, htmlPath, pngPath: resolvedPng, noPng, allowMilestones, nodeLabelOverride };
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmt(n) {
  return Number.isInteger(n) ? String(n) : String(+n.toFixed(2));
}

function visualUnits(str) {
  let u = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0);
    if (code >= 0x2e80 || (code >= 0xff01 && code <= 0xff60)) {
      u += 1.0;
    } else if (/[A-Z0-9]/.test(ch)) {
      u += 0.58;
    } else if (ch === ' ') {
      u += 0.3;
    } else {
      u += 0.5;
    }
  }
  return u;
}

function parseStartYM(startMonth) {
  const m = String(startMonth || '').match(/^(\d{4})-(\d{1,2})$/);
  if (!m) {
    throw new Error(`start_month 格式应为 YYYY-MM（例如 2027-01），当前为：${startMonth}`);
  }
  return { year: Number(m[1]), month: Number(m[2]) };
}

function resolveMonthWeeks(data, totalMonths) {
  if (data.month_weeks !== undefined && data.month_weeks !== null) {
    if (!Array.isArray(data.month_weeks) || data.month_weeks.length !== totalMonths) {
      throw new Error(`month_weeks 须为长度等于 total_months(${totalMonths}) 的正整数数组`);
    }
    const monthWeeks = data.month_weeks.map((v, idx) => {
      if (!Number.isInteger(v) || v < 1) {
        throw new Error(`month_weeks[${idx}] 须为正整数，当前为：${v}`);
      }
      return v;
    });
    return { monthWeeks, hasExplicitMonthWeeks: true };
  }
  const weeksPerMonth = Number(data.weeks_per_month ?? 4);
  if (!Number.isInteger(weeksPerMonth) || weeksPerMonth < 1) {
    throw new Error(`weeks_per_month 须为正整数，当前为：${data.weeks_per_month}`);
  }
  return {
    monthWeeks: Array(totalMonths).fill(weeksPerMonth),
    hasExplicitMonthWeeks: false,
  };
}

function buildMonthCalendar(startMonth, totalMonths, monthWeeks) {
  const { year: sy, month: sm } = parseStartYM(startMonth);
  const months = [];
  const slotToMonthWeek = [];
  const monthBoundarySlots = new Set();
  let accSlot = 0;

  for (let i = 0; i < totalMonths; i += 1) {
    const zeroIdx = sm - 1 + i;
    const year = sy + Math.floor(zeroIdx / 12);
    const month = (zeroIdx % 12) + 1;
    const weeks = monthWeeks[i];
    if (i > 0) {
      monthBoundarySlots.add(accSlot);
    }
    months.push({
      index: i,
      year,
      month,
      weeks,
      startSlot: accSlot,
      endSlot: accSlot + weeks,
    });
    for (let w = 1; w <= weeks; w += 1) {
      slotToMonthWeek.push({
        monthIdx: i,
        year,
        month,
        weekInMonth: w,
      });
    }
    accSlot += weeks;
  }

  const yearSpans = [];
  for (const item of months) {
    const last = yearSpans[yearSpans.length - 1];
    if (last && last.year === item.year) {
      last.count += 1;
      last.slotCount += item.weeks;
      if (item.weeks !== last.firstMonthWeeks) {
        last.isUniform = false;
      }
    } else {
      yearSpans.push({
        year: item.year,
        startIdx: item.index,
        count: 1,
        startSlot: item.startSlot,
        slotCount: item.weeks,
        firstMonthWeeks: item.weeks,
        isUniform: true,
      });
    }
  }
  return { months, yearSpans, slotToMonthWeek, monthBoundarySlots };
}

function shortMonthLabel(node) {
  if (node.short_month) return node.short_month;
  const m = String(node.month || '').match(/(\d+)\s*月/);
  return m ? `${m[1]}月` : String(node.month || '');
}

function computePillWidth(text) {
  const w = Math.ceil(visualUnits(text) * 8.6 + 6.5);
  return Math.max(53, w);
}

function resolveNodeLabel(data, override) {
  if (override) return override;
  if (data.node_label) return data.node_label;
  return data.node_source === 'self' ? '项目进度节点' : '招标进度节点';
}

function buildGanttSvg(data, opts = {}) {
  const totalMonths = Number(data.total_months);
  if (!Number.isInteger(totalMonths) || totalMonths < 1) {
    throw new Error(`total_months 须为正整数，当前为：${data.total_months}`);
  }
  const { monthWeeks, hasExplicitMonthWeeks } = resolveMonthWeeks(data, totalMonths);
  const expectedSlots = monthWeeks.reduce((sum, w) => sum + w, 0);
  const totalSlots = Number(data.total_slots ?? expectedSlots);
  const phases = data.phases || [];
  const nodes = data.nodes || [];
  const nodeLabel = resolveNodeLabel(data, opts.nodeLabelOverride);

  if (totalSlots !== expectedSlots) {
    if (hasExplicitMonthWeeks) {
      throw new Error(`total_slots(${totalSlots}) 与 sum(month_weeks)(${expectedSlots}) 不一致`);
    }
    throw new Error(
      `total_slots(${totalSlots}) 与 total_months(${totalMonths}) × weeks_per_month(${monthWeeks[0]}) 不一致`
    );
  }
  if (!phases.length) {
    throw new Error('phases 不能为空');
  }

  const isUniformWeeks = monthWeeks.every((w) => w === monthWeeks[0]);
  const { months, yearSpans, slotToMonthWeek, monthBoundarySlots } = buildMonthCalendar(
    data.start_month,
    totalMonths,
    monthWeeks
  );

  // ==================== 画布与列宽几何（默认总宽 1100px，对 12 月 × 4 周 100% 复刻出版级比例） ====================
  const CANVAS_W = 1100;
  const PAD_X = 12;
  const MARGIN_TOP = 10;
  const MARGIN_BOTTOM = 12;

  const WBS_W = 46;
  const DIAMOND_R = 5.5;

  // 左栏名称列宽：默认 280px（20 汉字余裕 > 30px）；若存在更长任务名自动平滑放宽（上限 340px）
  let maxNameUnits = 0;
  for (const p of phases) {
    maxNameUnits = Math.max(maxNameUnits, visualUnits(p.gantt_label || p.name));
    for (const t of p.tasks || []) {
      maxNameUnits = Math.max(maxNameUnits, visualUnits(t.gantt_label || t.name));
    }
  }
  let NAME_W = 280;
  if (maxNameUnits > 21) {
    NAME_W = Math.min(340, Math.ceil(maxNameUnits * 12.6 + 24));
  } else if (totalSlots > 56 && maxNameUnits < 18) {
    NAME_W = Math.max(220, Math.ceil(maxNameUnits * 12.6 + 24));
  }
  const LEFT_W = WBS_W + NAME_W;

  // 右侧节点标签外延区：末段有节点时预留足够外延宽度（12 月基准 78px），防止最后一项节点胶囊越界或截断进度条
  let maxTrailingPillW = 0;
  for (const nd of nodes) {
    const lblText = `${nd.id}(${shortMonthLabel(nd)})`;
    const pw = computePillWidth(lblText);
    if (nd.slot >= totalSlots - Math.max(2, Math.ceil(totalSlots * 0.18))) {
      maxTrailingPillW = Math.max(maxTrailingPillW, pw);
    }
  }
  const RIGHT_EXT = maxTrailingPillW > 0 ? Math.max(74, Math.ceil(maxTrailingPillW + DIAMOND_R + 12)) : 0;

  const OUTER_RIGHT = CANVAS_W - PAD_X; // 1088
  const TABLE_X = PAD_X; // 12
  const NAME_X = TABLE_X + WBS_W;
  const TIMELINE_X = TABLE_X + LEFT_W;
  const AVAIL_TIMELINE = OUTER_RIGHT - TIMELINE_X - RIGHT_EXT;
  if (AVAIL_TIMELINE < 260) {
    throw new Error(`可用时间轴宽度过窄（${AVAIL_TIMELINE}px），请精简任务名称长度或减少展示列数`);
  }

  const SLOT_W = +(AVAIL_TIMELINE / totalSlots).toFixed(4);
  const TIMELINE_W = SLOT_W * totalSlots;
  const TABLE_RIGHT = TIMELINE_X + TIMELINE_W;
  const TABLE_W = TABLE_RIGHT - TABLE_X;
  const FOOTER_W = OUTER_RIGHT - TABLE_X;
  const monthCols = months.map((m) => ({
    ...m,
    x: TIMELINE_X + m.startSlot * SLOT_W,
    w: m.weeks * SLOT_W,
  }));

  // ==================== 行高几何（超长任务数自动紧凑化，力保折算单页排版高 <= 850px） ====================
  const showWeeks = monthWeeks.some((w) => w > 1);
  const HDR_YEAR_H = 21;
  const HDR_MONTH_H = 20;
  const HDR_WEEK_H = showWeeks ? 18 : 0;
  const HEADER_H = HDR_YEAR_H + HDR_MONTH_H + HDR_WEEK_H;
  const BODY_TOP = MARGIN_TOP + HEADER_H;

  const phaseCount = phases.length;
  const taskCount = phases.reduce((sum, p) => sum + (p.tasks || []).length, 0);

  const nodeCols = nodes.length <= 1 ? 1 : 2;
  const nodeRowsPerCol = nodes.length > 0 ? Math.ceil(nodes.length / nodeCols) : 0;
  const FOOTER_GAP = 10;
  const LEGEND_H = 30;
  const NODE_PANEL_H = nodes.length > 0 ? Math.max(46, nodeRowsPerCol * 22 + 8) : 0;
  const FOOTER_H = LEGEND_H + NODE_PANEL_H;

  let PHASE_ROW_H = 26;
  let TASK_ROW_H = 25;
  let BAR_H = 13;
  let leftFontPhase = 12;
  let leftFontTask = 11.8;

  const estHeight = (pH, tH) =>
    BODY_TOP + phaseCount * pH + taskCount * tH + FOOTER_GAP + FOOTER_H + MARGIN_BOTTOM;

  if (Math.round((620 * estHeight(PHASE_ROW_H, TASK_ROW_H)) / CANVAS_W) > 850) {
    PHASE_ROW_H = 22;
    TASK_ROW_H = 21;
    BAR_H = 11;
    leftFontPhase = 11.2;
    leftFontTask = 11.0;
  }

  // 展平行清单并计算 Y 坐标
  const rows = [];
  let curY = BODY_TOP;
  let globalTaskIdx = 0;

  for (const phase of phases) {
    rows.push({ kind: 'phase', y: curY, h: PHASE_ROW_H, phase });
    curY += PHASE_ROW_H;
    for (const task of phase.tasks || []) {
      rows.push({
        kind: 'task',
        y: curY,
        h: TASK_ROW_H,
        task,
        phase,
        alt: globalTaskIdx % 2 === 1,
      });
      globalTaskIdx += 1;
      curY += TASK_ROW_H;
    }
  }

  const BODY_BOTTOM = curY;
  const BODY_H = BODY_BOTTOM - BODY_TOP;
  const FOOTER_Y = BODY_BOTTOM + FOOTER_GAP;
  const CANVAS_H = Math.ceil(FOOTER_Y + FOOTER_H + MARGIN_BOTTOM);

  // 建立进度节点映射与内部节点竖线集合（用于去重避免与月/周网格线重叠斑驳）
  const nodeByWbs = new Map();
  const nodeLineSlots = new Set();
  for (const nd of nodes) {
    nodeByWbs.set(nd.task_wbs, nd);
    const endSlotBoundary = nd.slot + 1;
    if (endSlotBoundary < totalSlots) {
      nodeLineSlots.add(endSlotBoundary);
    }
  }

  const svg = [];
  const push = (s) => svg.push(s);

  // ==================== 第 1 层：表头背景与表体行底纹 ====================
  push(
    `<rect x="${TABLE_X}" y="${MARGIN_TOP}" width="${WBS_W}" height="${HEADER_H}" fill="#efefef" stroke="#111111" stroke-width="0.9"/>`
  );
  push(
    `<rect x="${NAME_X}" y="${MARGIN_TOP}" width="${NAME_W}" height="${HEADER_H}" fill="#efefef" stroke="#111111" stroke-width="0.9"/>`
  );

  // 年份跨度表头
  for (const ys of yearSpans) {
    const yx = TIMELINE_X + ys.startSlot * SLOT_W;
    const yw = ys.slotCount * SLOT_W;
    push(
      `<rect x="${fmt(yx)}" y="${MARGIN_TOP}" width="${fmt(yw)}" height="${HDR_YEAR_H}" fill="#efefef" stroke="#111111" stroke-width="0.9"/>`
    );
  }

  // 月份行（按各月真实周数计算宽度 monthW[m] = SLOT_W * month_weeks[m]）
  const monthRowY = MARGIN_TOP + HDR_YEAR_H;
  for (const mc of monthCols) {
    push(
      `<rect x="${fmt(mc.x)}" y="${monthRowY}" width="${fmt(mc.w)}" height="${HDR_MONTH_H}" fill="#f7f7f7" stroke="#666666" stroke-width="0.75"/>`
    );
  }

  // 周次刻度行
  const weekRowY = monthRowY + HDR_MONTH_H;
  if (showWeeks) {
    for (let s = 0; s < totalSlots; s += 1) {
      const sx = TIMELINE_X + s * SLOT_W;
      push(
        `<rect x="${fmt(sx)}" y="${weekRowY}" width="${fmt(SLOT_W)}" height="${HDR_WEEK_H}" fill="#ffffff" stroke="#c2c2c2" stroke-width="0.6"/>`
      );
    }
  }

  // 表体行底纹（严格限定在主表宽度 TABLE_W 内，右侧保持纯白外延区）
  for (const r of rows) {
    if (r.kind === 'phase') {
      push(
        `<rect x="${TABLE_X}" y="${r.y}" width="${fmt(TABLE_W)}" height="${r.h}" fill="#f4f4f4" stroke="none"/>`
      );
    } else if (r.alt) {
      push(
        `<rect x="${TABLE_X}" y="${r.y}" width="${fmt(TABLE_W)}" height="${r.h}" fill="#fafafa" stroke="none"/>`
      );
    }
  }

  // ==================== 第 2 层：横向分隔线与竖向网格线（节点点划线去重不叠画） ====================
  for (const r of rows) {
    if (r.kind === 'phase') {
      if (r.y > BODY_TOP) {
        push(
          `<line x1="${TABLE_X}" y1="${r.y}" x2="${fmt(TABLE_RIGHT)}" y2="${r.y}" stroke="#777777" stroke-width="0.85"/>`
        );
      }
      push(
        `<line x1="${TABLE_X}" y1="${r.y + r.h}" x2="${fmt(TABLE_RIGHT)}" y2="${r.y + r.h}" stroke="#b8b8b8" stroke-width="0.75"/>`
      );
    } else {
      push(
        `<line x1="${TABLE_X}" y1="${r.y + r.h}" x2="${fmt(TABLE_RIGHT)}" y2="${r.y + r.h}" stroke="#e4e4e4" stroke-width="0.6"/>`
      );
    }
  }

  // 周次分隔虚线（若该位置为月界或已有节点点划线则跳过）
  if (showWeeks) {
    for (let s = 1; s < totalSlots; s += 1) {
      if (monthBoundarySlots.has(s) || nodeLineSlots.has(s)) continue;
      const sx = TIMELINE_X + s * SLOT_W;
      push(
        `<line x1="${fmt(sx)}" y1="${BODY_TOP}" x2="${fmt(sx)}" y2="${BODY_BOTTOM}" stroke="#dcdcdc" stroke-width="0.55" stroke-dasharray="2 2"/>`
      );
    }
  }

  // 月主分隔实线：表头全画；表体区在节点重合处跳过普通月实线
  for (let m = 1; m < totalMonths; m += 1) {
    const mc = monthCols[m];
    const mx = mc.x;
    const slotBoundary = mc.startSlot;
    const isYearBorder = mc.year !== monthCols[m - 1].year;
    const strokeCol = isYearBorder ? '#444444' : '#888888';
    const strokeW = isYearBorder ? '1.05' : '0.9';
    if (nodeLineSlots.has(slotBoundary)) {
      push(
        `<line x1="${fmt(mx)}" y1="${monthRowY}" x2="${fmt(mx)}" y2="${BODY_TOP}" stroke="${strokeCol}" stroke-width="${strokeW}"/>`
      );
    } else {
      push(
        `<line x1="${fmt(mx)}" y1="${monthRowY}" x2="${fmt(mx)}" y2="${BODY_BOTTOM}" stroke="${strokeCol}" stroke-width="${strokeW}"/>`
      );
    }
  }

  // 内部进度节点单一深色点划线纵向贯通表体
  for (const slotBoundary of [...nodeLineSlots].sort((a, b) => a - b)) {
    const mx = TIMELINE_X + slotBoundary * SLOT_W;
    push(
      `<line x1="${fmt(mx)}" y1="${BODY_TOP}" x2="${fmt(mx)}" y2="${BODY_BOTTOM}" stroke="#444444" stroke-width="0.95" stroke-dasharray="4 2 1.2 2"/>`
    );
  }

  // WBS 与任务名称竖向分隔线
  push(
    `<line x1="${NAME_X}" y1="${BODY_TOP}" x2="${NAME_X}" y2="${BODY_BOTTOM}" stroke="#cccccc" stroke-width="0.75"/>`
  );
  // 左栏与时间轴主分隔线
  push(
    `<line x1="${TIMELINE_X}" y1="${MARGIN_TOP}" x2="${TIMELINE_X}" y2="${BODY_BOTTOM}" stroke="#111111" stroke-width="1.15"/>`
  );
  // 表头底边主分隔线
  push(
    `<line x1="${TABLE_X}" y1="${BODY_TOP}" x2="${fmt(TABLE_RIGHT)}" y2="${BODY_TOP}" stroke="#111111" stroke-width="1.15"/>`
  );
  // 主表外框
  push(
    `<rect x="${TABLE_X}" y="${MARGIN_TOP}" width="${fmt(TABLE_W)}" height="${
      HEADER_H + BODY_H
    }" fill="none" stroke="#111111" stroke-width="1.2"/>`
  );

  // ==================== 第 3 层：表头文字 ====================
  push(
    `<text x="${TABLE_X + WBS_W / 2}" y="${MARGIN_TOP + HEADER_H / 2 + 4}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#000000">WBS</text>`
  );
  push(
    `<text x="${NAME_X + NAME_W / 2}" y="${MARGIN_TOP + HEADER_H / 2 + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="#000000">阶段与任务名称</text>`
  );

  if (yearSpans.length === 1) {
    let unitDesc;
    if (hasExplicitMonthWeeks && !isUniformWeeks) {
      unitDesc =
        totalMonths === 12
          ? `按真实公历划分，全年 ${totalSlots} 周`
          : `按真实公历划分，共 ${totalSlots} 周`;
    } else if (hasExplicitMonthWeeks) {
      unitDesc = showWeeks ? `按月及每周划分，共 ${totalSlots} 周` : '按月划分';
    } else {
      unitDesc = showWeeks ? `按月及每周划分，每月 ${monthWeeks[0]} 周` : '按月划分';
    }
    push(
      `<text x="${fmt(TIMELINE_X + TIMELINE_W / 2)}" y="${MARGIN_TOP + 14.5}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#000000">${esc(
        `${yearSpans[0].year} 年实施周期（${unitDesc}）`
      )}</text>`
    );
  } else {
    for (const ys of yearSpans) {
      const yx = TIMELINE_X + ys.startSlot * SLOT_W + (ys.slotCount * SLOT_W) / 2;
      let label = `${ys.year} 年`;
      if (ys.count >= 4) {
        if (hasExplicitMonthWeeks && !ys.isUniform) {
          label = `${ys.year} 年（共 ${ys.slotCount} 周）`;
        } else if (showWeeks) {
          label = `${ys.year} 年（每月 ${ys.firstMonthWeeks} 周）`;
        }
      }
      push(
        `<text x="${fmt(yx)}" y="${MARGIN_TOP + 14.5}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#000000">${esc(
          label
        )}</text>`
      );
    }
  }

  const minMonthW = Math.min(...monthCols.map((mc) => mc.w));
  const monthFontSize = minMonthW >= 34 ? 11.5 : minMonthW >= 24 ? 10.2 : 9.2;
  for (const mc of monthCols) {
    const mx = mc.x + mc.w / 2;
    const mLabel = mc.w >= 26 ? `${mc.month}月` : `${mc.month}`;
    push(
      `<text data-month-idx="${mc.index}" x="${fmt(mx)}" y="${monthRowY + 14}" text-anchor="middle" font-size="${monthFontSize}" font-weight="700" fill="#111111">${mLabel}</text>`
    );
  }

  if (showWeeks) {
    const weekFontSize = SLOT_W >= 12 ? 9.5 : SLOT_W >= 9.5 ? 8.6 : 7.8;
    for (let s = 0; s < totalSlots; s += 1) {
      if (SLOT_W < 7.5 && s % 2 === 1) continue;
      const sx = TIMELINE_X + s * SLOT_W + SLOT_W / 2;
      const weekNum = slotToMonthWeek[s].weekInMonth;
      push(
        `<text data-week-slot="${s}" x="${fmt(sx)}" y="${weekRowY + 12.6}" text-anchor="middle" font-size="${weekFontSize}" font-weight="400" fill="#555555">${weekNum}</text>`
      );
    }
  }

  // ==================== 第 4 层：阶段汇总括号条与任务进度条 ====================
  const BAR_OFFSET_Y = (TASK_ROW_H - BAR_H) / 2;

  for (const r of rows) {
    if (r.kind === 'phase') {
      const p = r.phase;
      const x0 = TIMELINE_X + p.start_slot * SLOT_W;
      const x1 = TIMELINE_X + (p.end_slot + 1) * SLOT_W;
      const yTop = r.y + Math.round(r.h * 0.31);
      const yMid = r.y + Math.round(r.h * 0.48);
      const yTip = r.y + Math.round(r.h * 0.71);
      const hookW = Math.min(6, (x1 - x0) / 4);
      const pts = [
        [x0, yTop],
        [x1, yTop],
        [x1, yTip],
        [x1 - hookW, yMid],
        [x0 + hookW, yMid],
        [x0, yTip],
      ]
        .map((pt) => `${fmt(pt[0])},${fmt(pt[1])}`)
        .join(' ');
      push(`<polygon points="${pts}" fill="#111111" stroke="#111111" stroke-width="0.5"/>`);
    } else {
      const t = r.task;
      const x0 = TIMELINE_X + t.start_slot * SLOT_W;
      const x1 = TIMELINE_X + (t.end_slot + 1) * SLOT_W;
      const w = Math.max(2, x1 - x0);
      const by = r.y + BAR_OFFSET_Y;

      if (t.critical) {
        push(
          `<rect x="${fmt(x0)}" y="${fmt(by)}" width="${fmt(w)}" height="${BAR_H}" rx="2" fill="#222222" stroke="#111111" stroke-width="0.6"/>`
        );
      } else {
        push(
          `<rect x="${fmt(x0)}" y="${fmt(by)}" width="${fmt(w)}" height="${BAR_H}" rx="2" fill="#d8d8d8" stroke="#222222" stroke-width="1"/>`
        );
      }
    }
  }

  // ==================== 第 5 层：进度节点菱形与统一右置标签 ====================
  for (const r of rows) {
    if (r.kind !== 'task') continue;
    const nd = nodeByWbs.get(r.task.wbs);
    if (!nd) continue;

    const mx = TIMELINE_X + (nd.slot + 1) * SLOT_W;
    const my = r.y + r.h / 2;
    const dPts = [
      `${fmt(mx)},${fmt(my - DIAMOND_R)}`,
      `${fmt(mx + DIAMOND_R)},${fmt(my)}`,
      `${fmt(mx)},${fmt(my + DIAMOND_R)}`,
      `${fmt(mx - DIAMOND_R)},${fmt(my)}`,
    ].join(' ');
    push(`<polygon points="${dPts}" fill="#000000" stroke="#ffffff" stroke-width="1.2"/>`);

    const lblText = `${nd.id}(${shortMonthLabel(nd)})`;
    const pillW = computePillWidth(lblText);
    const pillH = Math.min(15, r.h - 6);
    const pillY = r.y + (r.h - pillH) / 2;
    let pillX = mx + DIAMOND_R + 2.0;
    if (pillX + pillW > OUTER_RIGHT) {
      pillX = mx - DIAMOND_R - 2.0 - pillW;
    }

    push(
      `<rect data-pill="${esc(nd.id)}" x="${fmt(pillX)}" y="${fmt(pillY)}" width="${pillW}" height="${pillH}" rx="2" fill="#ffffff" stroke="#888888" stroke-width="0.6"/>`
    );
    push(
      `<text data-pill-text="${esc(nd.id)}" x="${fmt(pillX + pillW / 2)}" y="${fmt(
        my + 3.4
      )}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#000000">${esc(
        lblText
      )}</text>`
    );
  }

  // ==================== 第 6 层：左栏阶段编号、阶段名、WBS 编号与任务名称 ====================
  for (const r of rows) {
    if (r.kind === 'phase') {
      const ty = r.y + r.h / 2 + 4.2;
      push(
        `<text x="${TABLE_X + WBS_W / 2}" y="${fmt(ty)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#000000">${esc(
          r.phase.id
        )}</text>`
      );
      push(
        `<text x="${NAME_X + 8}" y="${fmt(ty)}" text-anchor="start" font-size="${leftFontPhase}" font-weight="700" fill="#000000">${esc(
          r.phase.gantt_label || r.phase.name
        )}</text>`
      );
    } else {
      const ty = r.y + r.h / 2 + 4.2;
      push(
        `<text x="${TABLE_X + WBS_W / 2}" y="${fmt(ty)}" text-anchor="middle" font-size="11.2" font-weight="400" fill="#333333">${esc(
          r.task.wbs
        )}</text>`
      );
      push(
        `<text x="${NAME_X + 8}" y="${fmt(ty)}" text-anchor="start" font-size="${leftFontTask}" font-weight="400" fill="#111111">${esc(
          r.task.gantt_label || r.task.name
        )}</text>`
      );
    }
  }

  // ==================== 第 7 层：底部图例与进度节点说明栏 ====================
  push(
    `<rect x="${TABLE_X}" y="${FOOTER_Y}" width="${FOOTER_W}" height="${LEGEND_H}" fill="#f5f5f5" stroke="none"/>`
  );
  if (NODE_PANEL_H > 0) {
    push(
      `<rect x="${TABLE_X}" y="${FOOTER_Y + LEGEND_H}" width="${FOOTER_W}" height="${NODE_PANEL_H}" fill="#ffffff" stroke="none"/>`
    );
    push(
      `<line x1="${TABLE_X}" y1="${FOOTER_Y + LEGEND_H}" x2="${OUTER_RIGHT}" y2="${
        FOOTER_Y + LEGEND_H
      }" stroke="#bdbdbd" stroke-width="0.8"/>`
    );
  }

  const NODE_TITLE_W = 100;
  const nodeAreaY = FOOTER_Y + LEGEND_H;
  if (NODE_PANEL_H > 0) {
    push(
      `<rect x="${TABLE_X}" y="${nodeAreaY}" width="${NODE_TITLE_W}" height="${NODE_PANEL_H}" fill="#f9f9f9" stroke="none"/>`
    );
    push(
      `<line x1="${TABLE_X + NODE_TITLE_W}" y1="${nodeAreaY}" x2="${TABLE_X + NODE_TITLE_W}" y2="${
        FOOTER_Y + FOOTER_H
      }" stroke="#cccccc" stroke-width="0.8"/>`
    );
  }
  push(
    `<rect x="${TABLE_X}" y="${FOOTER_Y}" width="${FOOTER_W}" height="${FOOTER_H}" fill="none" stroke="#111111" stroke-width="1"/>`
  );

  // 图例行内容（有节点 4 项、无节点 3 项，均匀平衡分布）
  const legMidY = FOOTER_Y + LEGEND_H / 2;
  const legTextY = legMidY + 3.8;
  push(
    `<text x="${TABLE_X + 16}" y="${legTextY}" text-anchor="start" font-size="11.5" font-weight="700" fill="#000000">图例：</text>`
  );

  const phaseRangeText =
    phases.length > 1 ? `${phases[0].id}～${phases[phases.length - 1].id}` : phases[0].id;
  const lgXs = nodes.length > 0 ? [104, 360, 556, 796] : [130, 460, 740];

  // 图例 1：阶段汇总条
  const lg1X = lgXs[0];
  const lg1Pts = [
    `${lg1X},${legMidY - 4}`,
    `${lg1X + 28},${legMidY - 4}`,
    `${lg1X + 28},${legMidY + 4}`,
    `${lg1X + 23},${legMidY}`,
    `${lg1X + 5},${legMidY}`,
    `${lg1X},${legMidY + 4}`,
  ].join(' ');
  push(`<polygon points="${lg1Pts}" fill="#111111" stroke="#111111" stroke-width="0.5"/>`);
  push(
    `<text x="${lg1X + 35}" y="${legTextY}" text-anchor="start" font-size="11.5" font-weight="400" fill="#222222">阶段汇总条（${esc(
      phaseRangeText
    )}）</text>`
  );

  // 图例 2：关键路径任务
  const lg2X = lgXs[1];
  push(
    `<rect x="${lg2X}" y="${legMidY - 5.5}" width="26" height="11" rx="2" fill="#222222" stroke="#111111" stroke-width="0.6"/>`
  );
  push(
    `<text x="${lg2X + 33}" y="${legTextY}" text-anchor="start" font-size="11.5" font-weight="400" fill="#222222">关键路径任务</text>`
  );

  // 图例 3：非关键路径并行任务
  const lg3X = lgXs[2];
  push(
    `<rect x="${lg3X}" y="${legMidY - 5.5}" width="26" height="11" rx="2" fill="#d8d8d8" stroke="#222222" stroke-width="1"/>`
  );
  push(
    `<text x="${lg3X + 33}" y="${legTextY}" text-anchor="start" font-size="11.5" font-weight="400" fill="#222222">非关键路径并行任务</text>`
  );

  // 图例 4：进度节点
  if (nodes.length > 0) {
    const lg4X = lgXs[3];
    const lg4Pts = [
      `${lg4X + 6},${legMidY - 5.5}`,
      `${lg4X + 11.5},${legMidY}`,
      `${lg4X + 6},${legMidY + 5.5}`,
      `${lg4X + 0.5},${legMidY}`,
    ].join(' ');
    const nodeRangeText =
      nodes.length > 1 ? `${nodes[0].id}～${nodes[nodes.length - 1].id}` : nodes[0].id;
    push(`<polygon points="${lg4Pts}" fill="#000000" stroke="#000000" stroke-width="0.5"/>`);
    push(
      `<text x="${lg4X + 19}" y="${legTextY}" text-anchor="start" font-size="11.5" font-weight="400" fill="#222222">${esc(
        nodeLabel
      )}（${esc(nodeRangeText)}）</text>`
    );

    // 底部进度节点说明栏左标题
    const titleMidY = nodeAreaY + NODE_PANEL_H / 2;
    push(
      `<text x="${TABLE_X + NODE_TITLE_W / 2}" y="${fmt(
        titleMidY - 5
      )}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#000000">${esc(
        nodeLabel
      )}</text>`
    );
    push(
      `<text x="${TABLE_X + NODE_TITLE_W / 2}" y="${fmt(
        titleMidY + 12
      )}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#000000">要求说明</text>`
    );

    // 底部进度节点说明（自动 1～2 列 × ceil(N/2) 行，按每列头部字宽动态算列内间距）
    const col0X = TABLE_X + NODE_TITLE_W + 16;
    const col1X = TABLE_X + NODE_TITLE_W + 496;
    const rowStep = 22;
    const startY = nodeAreaY + (NODE_PANEL_H - (nodeRowsPerCol - 1) * rowStep) / 2 + 4;
    const ndR = 4;

    const colHeadOffsets = [0, 0];
    nodes.forEach((nd, idx) => {
      const col = nodeCols === 1 ? 0 : idx < nodeRowsPerCol ? 0 : 1;
      const headStr = `${nd.display_id || nd.id}（${nd.month}）：`;
      const estW = Math.ceil(visualUnits(headStr) * 11.8 + 18);
      colHeadOffsets[col] = Math.max(colHeadOffsets[col], estW);
    });

    nodes.forEach((nd, idx) => {
      const col = nodeCols === 1 ? 0 : idx < nodeRowsPerCol ? 0 : 1;
      const row = nodeCols === 1 ? idx : idx % nodeRowsPerCol;
      const baseX = col === 0 ? col0X : col1X;
      const titleOffsetX = colHeadOffsets[col];
      const cy = startY + row * rowStep - 3.5;
      const ty = startY + row * rowStep;

      const dPts = [
        `${fmt(baseX + ndR)},${fmt(cy - ndR)}`,
        `${fmt(baseX + 2 * ndR)},${fmt(cy)}`,
        `${fmt(baseX + ndR)},${fmt(cy + ndR)}`,
        `${fmt(baseX)},${fmt(cy)}`,
      ].join(' ');
      push(`<polygon points="${dPts}" fill="#000000" stroke="none"/>`);

      const headStr = `${nd.display_id || nd.id}（${nd.month}）：`;
      push(
        `<text data-node-head="${idx}" x="${fmt(baseX + 13)}" y="${fmt(
          ty
        )}" text-anchor="start" font-size="11.5" font-weight="700" fill="#000000">${esc(
          headStr
        )}</text>`
      );
      push(
        `<text data-node-title="${idx}" x="${fmt(baseX + titleOffsetX)}" y="${fmt(
          ty
        )}" text-anchor="start" font-size="11.5" font-weight="400" fill="#222222">${esc(
          nd.title
        )}</text>`
      );
    });
  }

  return {
    width: CANVAS_W,
    height: CANVAS_H,
    timelineX: TIMELINE_X,
    tableRight: TABLE_RIGHT,
    outerRight: OUTER_RIGHT,
    bodyTop: BODY_TOP,
    bodyBottom: BODY_BOTTOM,
    slotW: SLOT_W,
    monthBounds: monthCols.map((mc) => ({ index: mc.index, x: mc.x, w: mc.w })),
    nodeLabel,
    svgXml: [
      `<svg viewBox="0 0 ${CANVAS_W} ${CANVAS_H}" width="${CANVAS_W}" height="${CANVAS_H}" xmlns="http://www.w3.org/2000/svg">`,
      ...svg.map((line) => `  ${line}`),
      '</svg>',
    ].join('\n'),
  };
}

function buildHtml(data, built) {
  const title = `${data.project_name || '项目'}实施进度甘特图`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #000000;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  }
  .diagram {
    width: ${built.width}px;
    height: ${built.height}px;
    background: #ffffff;
  }
  svg {
    display: block;
    width: ${built.width}px;
    height: ${built.height}px;
    background: #ffffff;
    font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  }
</style>
</head>
<body>
<div class="diagram" id="plan-gantt-schedule">
${built.svgXml}
</div>
</body>
</html>
`;
}

function readPngSize(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.dataPath)) {
    console.error(`错误：找不到进度数据源 ${opts.dataPath}`);
    process.exit(2);
  }

  const data = JSON.parse(fs.readFileSync(opts.dataPath, 'utf-8'));
  const phases = data.phases || [];
  const totalTasks = phases.reduce((sum, p) => sum + (p.tasks || []).length, 0);
  const criticalTasks = phases.reduce(
    (sum, p) => sum + (p.tasks || []).filter((t) => t.critical).length,
    0
  );
  const nonCriticalTasks = totalTasks - criticalTasks;
  const nodes = data.nodes || [];

  const built = buildGanttSvg(data, opts);
  const htmlOut = buildHtml(data, built);

  const forbiddenChecks = [
    ['旬', /旬/g],
    ['春节', /春节/g],
  ];
  if (!opts.allowMilestones) {
    forbiddenChecks.push(['里程碑', /里程碑/g], ['M1~M9', /\bM[1-9]\b/g]);
  }
  for (const [label, re] of forbiddenChecks) {
    const hits = htmlOut.match(re) || [];
    if (hits.length > 0) {
      throw new Error(`禁词拦截：甘特图 HTML/SVG 中检出“${label}”共 ${hits.length} 处！`);
    }
  }

  fs.mkdirSync(path.dirname(opts.htmlPath), { recursive: true });
  fs.writeFileSync(opts.htmlPath, htmlOut, 'utf-8');
  console.log(`已生成 HTML：${opts.htmlPath}`);

  if (opts.noPng) {
    const dispH = Math.round((620 * built.height) / built.width);
    console.log(
      `数据源：${phases.length} 阶段 / ${totalTasks} 任务（关键 ${criticalTasks} + 非关键 ${nonCriticalTasks}） / ${data.total_slots} 时槽 / ${nodes.length} ${built.nodeLabel}`
    );
    console.log(`画布尺寸：SVG ${built.width}x${built.height}px | 折算 620 宽排版高 ${dispH}px (红线 <=850)`);
    return;
  }

  fs.mkdirSync(path.dirname(opts.pngPath), { recursive: true });
  const browser = await launchBrowser();
  let geometryReport;
  try {
    const context = await browser.newContext({
      viewport: { width: built.width + 60, height: built.height + 60 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(opts.htmlPath).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    geometryReport = await page.evaluate(
      ({ canvasW, canvasH, timelineX, outerRight, bodyTop, bodyBottom, slotW, monthBounds }) => {
        const svg = document.querySelector('.diagram svg');
        const sr = svg.getBoundingClientRect();
        const issues = [];
        let maxLeftTextRight = 0;
        let maxAnyRight = 0;
        const pillMargins = [];
        const nodeGaps = [];

        for (const el of svg.querySelectorAll('text')) {
          const r = el.getBoundingClientRect();
          const left = r.left - sr.left;
          const right = r.right - sr.left;
          const top = r.top - sr.top;
          const bottom = r.bottom - sr.top;
          const txt = el.textContent.trim();

          if (right > maxAnyRight) maxAnyRight = right;
          if (left < 0 || right > canvasW || top < 0 || bottom > canvasH) {
            issues.push(`文本越界画布: "${txt}" [${left.toFixed(1)}, ${right.toFixed(1)}]`);
          }
          if (top > bodyTop - 3 && bottom < bodyBottom + 2 && left < timelineX) {
            if (right > maxLeftTextRight) maxLeftTextRight = right;
            if (right > timelineX - 4) {
              issues.push(
                `左栏文本贴近/越过时间轴分界线(${timelineX}): "${txt}" right=${right.toFixed(1)}`
              );
            }
          }
          if (right > outerRight + 1) {
            issues.push(`文本越过右边界(${outerRight}): "${txt}" right=${right.toFixed(1)}`);
          }
        }

        // 检查月份表头文字是否完整落在对应月宽内
        for (const mb of monthBounds) {
          const mEl = svg.querySelector(`text[data-month-idx="${mb.index}"]`);
          if (!mEl) continue;
          const mr = mEl.getBoundingClientRect();
          const mLeft = mr.left - sr.left;
          const mRight = mr.right - sr.left;
          if (mLeft < mb.x + 1 || mRight > mb.x + mb.w - 1) {
            issues.push(
              `月份表头溢出单元格: #${mb.index + 1} "${mEl.textContent.trim()}" [${mLeft.toFixed(1)}, ${mRight.toFixed(1)}] vs [${mb.x.toFixed(1)}, ${(mb.x + mb.w).toFixed(1)}]`
            );
          }
        }

        // 检查周次刻度文字是否落在对应槽宽内且相邻不挤压
        let prevWeekRight = -Infinity;
        for (const wEl of svg.querySelectorAll('text[data-week-slot]')) {
          const sIdx = Number(wEl.getAttribute('data-week-slot'));
          const wr = wEl.getBoundingClientRect();
          const wLeft = wr.left - sr.left;
          const wRight = wr.right - sr.left;
          const cellLeft = timelineX + sIdx * slotW;
          const cellRight = cellLeft + slotW;
          if (wLeft < cellLeft + 0.5 || wRight > cellRight - 0.5) {
            issues.push(
              `周次刻度越界槽宽: slot=${sIdx} "${wEl.textContent.trim()}" [${wLeft.toFixed(1)}, ${wRight.toFixed(1)}] vs [${cellLeft.toFixed(1)}, ${cellRight.toFixed(1)}]`
            );
          }
          if (wLeft < prevWeekRight + 1.5) {
            issues.push(`相邻周次刻度间距过紧: slot=${sIdx} gap=${(wLeft - prevWeekRight).toFixed(1)}px`);
          }
          prevWeekRight = wRight;
        }

        for (const rect of svg.querySelectorAll('rect[data-pill]')) {
          const id = rect.getAttribute('data-pill');
          const txt = svg.querySelector(`text[data-pill-text="${id}"]`);
          const rr = rect.getBoundingClientRect();
          const tr = txt.getBoundingClientRect();
          const padL = tr.left - rr.left;
          const padR = rr.right - tr.right;
          const rectRight = rr.right - sr.left;
          pillMargins.push(`${id}:pad=${padL.toFixed(1)}/${padR.toFixed(1)},right=${rectRight.toFixed(1)}`);
          if (padL < 2.5 || padR < 2.5) {
            issues.push(`节点标签框内边距不足: ${id} (${padL.toFixed(1)}/${padR.toFixed(1)})`);
          }
          if (rectRight > outerRight + 0.5) {
            issues.push(`节点标签框越过右边界(${outerRight}): ${id} right=${rectRight.toFixed(1)}`);
          }
        }

        const nodeTitleRects = [];
        for (const head of svg.querySelectorAll('text[data-node-head]')) {
          const idx = head.getAttribute('data-node-head');
          const title = svg.querySelector(`text[data-node-title="${idx}"]`);
          const hr = head.getBoundingClientRect();
          const tr = title.getBoundingClientRect();
          const gap = tr.left - hr.right;
          nodeGaps.push(`#${Number(idx) + 1}:${gap.toFixed(1)}px`);
          if (gap < 2) {
            issues.push(`底部节点说明间距过紧: #${Number(idx) + 1} gap=${gap.toFixed(1)}px`);
          }
          nodeTitleRects.push({ idx: Number(idx) + 1, rect: tr, headLeft: hr.left });
        }

        // 检查底部两列节点说明之间是否碰撞
        for (let i = 0; i < nodeTitleRects.length; i += 1) {
          for (let j = i + 1; j < nodeTitleRects.length; j += 1) {
            const a = nodeTitleRects[i];
            const b = nodeTitleRects[j];
            if (Math.abs(a.rect.top - b.rect.top) < 8) {
              const leftCol = a.rect.left < b.headLeft ? a : b;
              const rightCol = leftCol === a ? b : a;
              if (leftCol.rect.right > rightCol.headLeft - 8) {
                issues.push(
                  `底部节点说明左右列撞车: #${leftCol.idx} 右缘贴近 #${rightCol.idx} 左缘`
                );
              }
            }
          }
        }

        return {
          issues,
          maxLeftTextRight: +maxLeftTextRight.toFixed(1),
          maxAnyRight: +maxAnyRight.toFixed(1),
          pillMargins,
          nodeGaps,
        };
      },
      {
        canvasW: built.width,
        canvasH: built.height,
        timelineX: built.timelineX,
        outerRight: built.outerRight,
        bodyTop: built.bodyTop,
        bodyBottom: built.bodyBottom,
        slotW: built.slotW,
        monthBounds: built.monthBounds,
      }
    );

    await page.locator('.diagram').screenshot({ path: opts.pngPath, type: 'png' });
  } finally {
    await browser.close();
  }

  const pngSize = readPngSize(opts.pngPath);
  const dispH = Math.round((620 * pngSize.height) / pngSize.width);
  const ratio = +Math.max(pngSize.width / pngSize.height, pngSize.height / pngSize.width).toFixed(2);

  console.log(`已生成 PNG ：${opts.pngPath}`);
  console.log(
    `数据源校验：${phases.length} 阶段 / ${totalTasks} WBS 任务（关键 ${criticalTasks} + 非关键 ${nonCriticalTasks}） / ${data.total_slots} 时槽 / ${nodes.length} ${built.nodeLabel}`
  );
  console.log(
    `画布尺寸：SVG ${built.width}x${built.height}px | PNG ${pngSize.width}x${pngSize.height}px | 折算 620 宽排版高 ${dispH}px (红线 <=850) | 宽高比 ${ratio} (红线 <=2.2)`
  );
  console.log(
    `文本边界自检：左栏最大右边界 ${geometryReport.maxLeftTextRight}px (分界线 ${built.timelineX}px) | 全图最大右边界 ${geometryReport.maxAnyRight}px (右边界 ${built.outerRight}px)`
  );
  if (geometryReport.pillMargins.length) {
    console.log(`节点标签框实测：${geometryReport.pillMargins.join(' | ')}`);
  }
  if (geometryReport.nodeGaps.length) {
    console.log(`底部说明栏间距：${geometryReport.nodeGaps.join(' | ')}`);
  }
  if (dispH > 850) {
    geometryReport.issues.push(`折算 620 宽排版高 ${dispH}px 超过 850px 单页红线，建议合并过细任务行`);
  }

  if (geometryReport.issues.length) {
    console.error('发现几何告警：');
    for (const msg of geometryReport.issues) console.error(`  - ${msg}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`错误：${err.message}`);
  process.exit(1);
});
