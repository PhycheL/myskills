#!/usr/bin/env node
/**
 * 投标文件标准“纵向竖排树状组成图（系统/模块功能组成图）”生成器。
 *
 * 视觉与工程规范：
 * - 纯白底黑线直角扁平风格：纯白背景(#ffffff)、纯黑直角矩形框(无阴影/无填充底纹/无圆角)、
 *   纯黑直角正交无箭头总线、纯黑文字，图内绝不绘制图题与图号；
 * - 支持 3 级标准纵向展开（顶层横排根框 → 中间横排一级模块框 → 底层等宽等高竖排修长叶节点框）
 *   以及 2 级退化展开（所有模块无 children 或 modules 为纯字符串数组时，顶层根框直连竖排叶节点框）；
 * - 竖排叶节点文字每汉字独占一行居中垂直堆叠，连续 ASCII 词（如 TCP、C++、XML）保持为单行水平整体单元；
 * - 默认全单排横向完全排列（不自动拆上下多排，绝不画左侧外绕线），画布宽度随模块与叶节点数量自适应紧凑展开
 *   （宽幅单排上限 2400px），保证同等 A4 页面宽下打印物理字号最大化；
 *   仅当 JSON 中显式指定 rows 或 max_per_row 时才按列对齐折为多排，并从顶排横总线最左侧外通道垂直引下主干总线；
 * - 输出纯扁平 <rect>/<line>/<text>/<tspan> SVG（无 transform/use/clipPath/filter/writing-mode），
 *   100% 兼容 export-html-to-svg.mjs → html_to_vsdx.py → check_vsdx.py 原生可编辑 Visio 转换；
 * - 内置 Playwright + 本机 Chrome 2x PNG 渲染与全量浏览器几何实测自检。
 *
 * 用法：
 *   node gen-composition.mjs <composition.json> <输出.html> [--png <输出.png>] [--no-png]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchBrowser } from './lib/launch-browser.mjs';

if (!process.env.FIGURE_PLAYWRIGHT_DIR) {
  for (const cand of [path.join(os.tmpdir(), 'figure-playwright'), '/tmp/figure-playwright']) {
    if (fs.existsSync(cand)) {
      process.env.FIGURE_PLAYWRIGHT_DIR = cand;
      break;
    }
  }
}

const DEFAULT_FONT_FAMILY =
  '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
const STANDARD_CANVAS_W = 1100;
const MAX_SINGLE_ROW_W = 2400;
const MAX_RATIO = 2.2;
const MAX_DISP_H = 850;
const BASELINE_SHIFT = 0.32;

function usage() {
  console.error(
    '用法：node gen-composition.mjs <composition.json> <输出.html> [--png <输出.png>] [--no-png]'
  );
  process.exit(2);
}

function parseArgs(argv) {
  const pos = [];
  let pngPath = '';
  let noPng = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--png') {
      pngPath = argv[++i] || '';
      if (!pngPath) usage();
    } else if (a === '--no-png') {
      noPng = true;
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
  return { dataPath, htmlPath, pngPath: resolvedPng, noPng };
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
    if (code >= 0x2e80 || (code >= 0xff00 && code <= 0xffef)) {
      u += 1.0;
    } else if (ch === ' ') {
      u += 0.3;
    } else if (/[A-Z0-9]/.test(ch)) {
      u += 0.64;
    } else if (/[a-z]/.test(ch)) {
      u += 0.56;
    } else {
      u += 0.55;
    }
  }
  return u;
}

function measureTextPx(str, fontSize, bold = false) {
  return visualUnits(str) * fontSize * (bold ? 1.07 : 1.02);
}

/** 将横排文字切为不可撕裂的原子 token（连续 ASCII 词保持整体，中文逐字）。 */
function tokenizeHorizontal(str) {
  const tokens = [];
  const re = /[A-Za-z0-9][A-Za-z0-9+.#/_-]*|\.[A-Za-z0-9+.#_-]+|\s+|[^\s]/gu;
  let m;
  while ((m = re.exec(str)) !== null) {
    tokens.push(m[0]);
  }
  return tokens;
}

/** 单行无法放下时按均衡宽度自动折为 2 行或 3 行，支持用户 \n 手动折行。 */
function wrapHorizontal(text, maxPx, fontSize, bold = true, maxLines = 3) {
  const rawLines = String(text)
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const out = [];

  for (const seg of rawLines) {
    if (measureTextPx(seg, fontSize, bold) <= maxPx || maxLines <= 1) {
      out.push(seg);
      continue;
    }
    const tokens = tokenizeHorizontal(seg);
    if (tokens.length <= 1) {
      out.push(seg);
      continue;
    }

    // 尝试最优 2 行均衡折行
    let best2 = null;
    for (let i = 1; i < tokens.length; i += 1) {
      const l1 = tokens.slice(0, i).join('').trim();
      const l2 = tokens.slice(i).join('').trim();
      if (!l1 || !l2) continue;
      const w1 = measureTextPx(l1, fontSize, bold);
      const w2 = measureTextPx(l2, fontSize, bold);
      const maxW = Math.max(w1, w2);
      const diff = Math.abs(w1 - w2);
      // 孤字惩罚（避免第二行或第一行只剩单个汉字）
      const orphanPenalty =
        [...l2].length === 1 || [...l1].length === 1 ? fontSize * 0.9 : 0;
      // 偏好第一行略大于等于第二行，视觉更稳重
      const balanceBias = w1 < w2 ? fontSize * 0.08 : 0;
      const score = maxW + diff * 0.12 + orphanPenalty + balanceBias;
      if (!best2 || score < best2.score) {
        best2 = { lines: [l1, l2], maxW, score };
      }
    }

    if (best2 && (maxLines <= 2 || best2.maxW <= maxPx * 1.02 || tokens.length <= 4)) {
      out.push(...best2.lines);
      continue;
    }

    // 2 行仍偏宽时尝试最优 3 行均衡折行
    let best3 = null;
    for (let i = 1; i < tokens.length - 1; i += 1) {
      for (let j = i + 1; j < tokens.length; j += 1) {
        const l1 = tokens.slice(0, i).join('').trim();
        const l2 = tokens.slice(i, j).join('').trim();
        const l3 = tokens.slice(j).join('').trim();
        if (!l1 || !l2 || !l3) continue;
        const w1 = measureTextPx(l1, fontSize, bold);
        const w2 = measureTextPx(l2, fontSize, bold);
        const w3 = measureTextPx(l3, fontSize, bold);
        const maxW = Math.max(w1, w2, w3);
        const orphanPenalty =
          [...l1].length === 1 || [...l3].length === 1 ? fontSize * 0.8 : 0;
        const score = maxW + (Math.max(w1, w2, w3) - Math.min(w1, w2, w3)) * 0.1 + orphanPenalty;
        if (!best3 || score < best3.score) {
          best3 = { lines: [l1, l2, l3], maxW, score };
        }
      }
    }

    if (best3 && (!best2 || best3.maxW < best2.maxW * 0.86)) {
      out.push(...best3.lines);
    } else if (best2) {
      out.push(...best2.lines);
    } else {
      out.push(seg);
    }
  }
  return out;
}

/**
 * 竖排叶节点分词：
 * - 每个汉字/非 ASCII 字符独占一行；
 * - 连续 ASCII 词（如 TCP、C++、XML、HTTP、V2.0）保持为单行水平整体单元，不拆散字母；
 * - 若超长 ASCII 复合串（如 TCP/UDP/HTTP）超过 5 字符且含 / 或 -，按分隔符拆为紧凑单元；
 * - 支持显式 \n 换行（单行若全 ASCII 或仅 1 字则按原样保留，含多汉字则自动竖拆）。
 */
function tokenizeVertical(text) {
  const units = [];
  const rawParts = String(text)
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  const asciiRe = /([A-Za-z0-9][A-Za-z0-9+.#/_-]*|\.[A-Za-z0-9+.#_-]+)/g;

  for (const part of rawParts) {
    let lastIdx = 0;
    let m;
    asciiRe.lastIndex = 0;
    while ((m = asciiRe.exec(part)) !== null) {
      if (m.index > lastIdx) {
        const before = part.slice(lastIdx, m.index);
        for (const ch of before) {
          if (!/\s/.test(ch)) units.push(ch);
        }
      }
      const token = m[0];
      if (token.length > 5 && /[/-]/.test(token)) {
        const sub = token.split(/(?<=[/-])/).filter(Boolean);
        units.push(...sub);
      } else {
        units.push(token);
      }
      lastIdx = m.index + token.length;
    }
    if (lastIdx < part.length) {
      const rest = part.slice(lastIdx);
      for (const ch of rest) {
        if (!/\s/.test(ch)) units.push(ch);
      }
    }
  }
  return units;
}

function normalizeData(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('JSON 根节点必须为对象');
  }
  const root = typeof raw.root === 'string' ? raw.root.trim() : '';
  if (!root) {
    throw new Error('缺少必填字段 root（顶层总框名称）');
  }
  if (!Array.isArray(raw.modules) || raw.modules.length === 0) {
    throw new Error('缺少必填字段 modules，且必须为非空数组');
  }

  const modules = raw.modules.map((item, idx) => {
    if (typeof item === 'string') {
      const name = item.trim();
      if (!name) throw new Error(`modules[${idx}] 不能为空字符串`);
      return { name, children: [] };
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`modules[${idx}] 必须为对象 { name, children? } 或字符串`);
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) throw new Error(`modules[${idx}].name 不能为空`);
    let children = [];
    if (item.children !== undefined && item.children !== null) {
      if (!Array.isArray(item.children)) {
        throw new Error(`modules[${idx}].children 必须为字符串数组`);
      }
      children = item.children.map((ch, cIdx) => {
        if (typeof ch !== 'string' || !ch.trim()) {
          throw new Error(`modules[${idx}].children[${cIdx}] 必须为非空字符串`);
        }
        return ch.trim();
      });
    }
    return { name, children };
  });

  const isTwoLevel = modules.every((m) => m.children.length === 0);

  let width = null;
  if (raw.width !== undefined && raw.width !== null) {
    width = Number(raw.width);
    if (!Number.isFinite(width) || width < 420 || width > MAX_SINGLE_ROW_W) {
      throw new Error(`width 须在 [420, ${MAX_SINGLE_ROW_W}] 范围内，当前为：${raw.width}`);
    }
  }

  let maxPerRow = null;
  if (raw.max_per_row !== undefined && raw.max_per_row !== null) {
    maxPerRow = Number(raw.max_per_row);
    if (!Number.isInteger(maxPerRow) || maxPerRow < 1) {
      throw new Error(`max_per_row 须为正整数，当前为：${raw.max_per_row}`);
    }
  }

  let rows = null;
  if (raw.rows !== undefined && raw.rows !== null) {
    if (!Array.isArray(raw.rows) || raw.rows.length === 0) {
      throw new Error('rows 须为非空正整数数组');
    }
    rows = raw.rows.map((v, i) => {
      if (!Number.isInteger(v) || v < 1) {
        throw new Error(`rows[${i}] 须为正整数，当前为：${v}`);
      }
      return v;
    });
    const sum = rows.reduce((a, b) => a + b, 0);
    if (sum !== modules.length) {
      throw new Error(`rows 各排数量之和(${sum}) 与 modules 总数(${modules.length}) 不一致`);
    }
  }

  let leafHeight = null;
  if (raw.leaf_height !== undefined && raw.leaf_height !== null) {
    leafHeight = Number(raw.leaf_height);
    if (!Number.isFinite(leafHeight) || leafHeight < 60) {
      throw new Error(`leaf_height 须为 >= 60 的正数，当前为：${raw.leaf_height}`);
    }
  }

  const fontFamily =
    typeof raw.font_family === 'string' && raw.font_family.trim()
      ? raw.font_family.trim()
      : DEFAULT_FONT_FAMILY;

  const title =
    typeof raw.title === 'string' && raw.title.trim()
      ? raw.title.trim()
      : root.replace(/\s+/g, '');

  return {
    title,
    root,
    modules,
    isTwoLevel,
    width,
    maxPerRow,
    rows,
    leafHeight,
    fontFamily,
  };
}

function splitBalanced(total, maxPerRow) {
  if (total <= maxPerRow) return [total];
  const numRows = Math.ceil(total / maxPerRow);
  const res = [];
  let rem = total;
  for (let r = 0; r < numRows; r += 1) {
    const take = Math.ceil(rem / (numRows - r));
    res.push(take);
    rem -= take;
  }
  return res;
}

function sliceByRowCounts(items, counts) {
  const out = [];
  let idx = 0;
  for (const c of counts) {
    out.push(items.slice(idx, idx + c));
    idx += c;
  }
  return out;
}

/** 2 级退化模式求解：顶层根框 → 竖排长条叶节点框（支持单排与多排）。 */
function solveTwoLevel(norm, rowCounts) {
  const leafItems = norm.modules.map((m) => ({
    raw: m.name,
    units: tokenizeVertical(m.name),
  }));
  const rowGroups = sliceByRowCounts(leafItems, rowCounts);
  const isMultiRow = rowGroups.length > 1;
  const maxCols = Math.max(...rowGroups.map((g) => g.length));

  const maxLeafUnits = Math.max(...leafItems.map((it) => it.units.length));
  const maxUnitSpan = Math.max(
    1.0,
    ...leafItems.flatMap((it) => it.units.map((u) => visualUnits(u)))
  );

  const wLimit = norm.width ?? (isMultiRow ? STANDARD_CANVAS_W : MAX_SINGLE_ROW_W);
  const trunkX = 20;

  const baseTwoPresets = isMultiRow
    ? [
        { leafFs: 14, rootFs: 17, gap: 16, idealLeafW: 46, maxLeafW: 48, lineRatio: 1.27, leftPad: 38, rightPad: 22, maxW: wLimit },
        { leafFs: 13.5, rootFs: 16.5, gap: 14, idealLeafW: 44, maxLeafW: 46, lineRatio: 1.26, leftPad: 38, rightPad: 22, maxW: wLimit },
        { leafFs: 13, rootFs: 16, gap: 10, idealLeafW: 42, maxLeafW: 44, lineRatio: 1.24, leftPad: 38, rightPad: 22, maxW: wLimit },
        { leafFs: 12.5, rootFs: 16, gap: 8, idealLeafW: 40, maxLeafW: 42, lineRatio: 1.22, leftPad: 38, rightPad: 22, maxW: wLimit },
        { leafFs: 12, rootFs: 15.5, gap: 6, idealLeafW: 38, maxLeafW: 40, lineRatio: 1.2, leftPad: 38, rightPad: 22, maxW: wLimit },
        { leafFs: 11.5, rootFs: 15.5, gap: 5, idealLeafW: 36, maxLeafW: 38, lineRatio: 1.18, leftPad: 38, rightPad: 22, maxW: wLimit },
      ]
    : (() => {
        const reg = [
          { leafFs: 14, rootFs: 17, gap: 18, idealLeafW: 48, maxLeafW: 48, lineRatio: 1.28, leftPad: 28, rightPad: 28, maxW: 1080 },
          { leafFs: 14, rootFs: 17, gap: 12, idealLeafW: 44, maxLeafW: 46, lineRatio: 1.26, leftPad: 26, rightPad: 26, maxW: STANDARD_CANVAS_W },
        ];
        const mid = [
          { leafFs: 14, rootFs: 17.5, gap: 8, idealLeafW: 36, maxLeafW: 40, lineRatio: 1.25, leftPad: 22, rightPad: 22, maxW: 1320 },
        ];
        const wide = [
          { leafFs: 14, rootFs: 18, gap: 5, idealLeafW: 30, maxLeafW: 32, lineRatio: 1.24, leftPad: 20, rightPad: 20, maxW: MAX_SINGLE_ROW_W },
          { leafFs: 13, rootFs: 17.5, gap: 4.5, idealLeafW: 28, maxLeafW: 30, lineRatio: 1.22, leftPad: 18, rightPad: 18, maxW: MAX_SINGLE_ROW_W },
          { leafFs: 12.5, rootFs: 17, gap: 4, idealLeafW: 26, maxLeafW: 28, lineRatio: 1.2, leftPad: 16, rightPad: 16, maxW: MAX_SINGLE_ROW_W },
          { leafFs: 12, rootFs: 16.5, gap: 3.5, idealLeafW: 24, maxLeafW: 26, lineRatio: 1.18, leftPad: 14, rightPad: 14, maxW: MAX_SINGLE_ROW_W },
          { leafFs: 11, rootFs: 16, gap: 3, idealLeafW: 22, maxLeafW: 24, lineRatio: 1.16, leftPad: 12, rightPad: 12, maxW: MAX_SINGLE_ROW_W },
        ];
        if (norm.width !== null) {
          return [...reg, ...mid, ...wide].map((p) => ({ ...p, maxW: norm.width }));
        }
        if (maxCols <= 14) return [...reg, ...mid, ...wide];
        if (maxCols <= 26) return [...mid, ...wide];
        return wide;
      })();

  let chosen = null;
  for (const p of baseTwoPresets) {
    const availW = p.maxW - p.leftPad - p.rightPad;
    const minLeafW = Math.max(Math.min(24, p.idealLeafW), Math.ceil(maxUnitSpan * p.leafFs * 1.06 + 8));
    const maxFeasibleLeafW = Math.floor((availW - (maxCols - 1) * p.gap) / maxCols);
    const useIdeal = norm.width === null && !isMultiRow;
    const targetLeafW = Math.max(p.idealLeafW, minLeafW);
    const leafFloor = useIdeal ? targetLeafW : minLeafW;
    if (maxFeasibleLeafW >= leafFloor) {
      const leafW = useIdeal ? targetLeafW : Math.min(p.maxLeafW, maxFeasibleLeafW);
      chosen = { ...p, leafW, minLeafW, availW };
      break;
    }
  }
  if (!chosen) {
    throw new Error(
      `2 级组成图单排叶节点过多（${maxCols} 个），无法在 ${wLimit}px 内清晰排布，请显式设置 rows 或 max_per_row 折为多排`
    );
  }

  let { leafFs, rootFs, gap, leafW, lineRatio, leftPad, rightPad, availW } = chosen;
  let lineStep = +(leafFs * lineRatio).toFixed(2);
  let leafPadY = !isMultiRow && maxCols > 14 ? 12 : 14;
  let leafH =
    norm.leafHeight ??
    Math.max(
      Math.round(leafW * 2.15),
      Math.ceil((maxLeafUnits - 1) * lineStep + leafFs + 2 * leafPadY)
    );

  // 计算根框（先粗算根框宽度，用于保底画布宽）
  const rootLinesInit = wrapHorizontal(norm.root, Math.min(availW * 0.85, 680), rootFs, true);
  const rootNeedW = Math.max(
    220,
    Math.ceil(Math.max(...rootLinesInit.map((l) => measureTextPx(l, rootFs, true))) + 56)
  );
  const rootH = rootLinesInit.length === 1 ? Math.max(46, Math.ceil(rootFs + 28)) : rootLinesInit.length === 2 ? 62 : 78;

  const contentW = maxCols * leafW + (maxCols - 1) * gap;
  let canvasW;
  if (norm.width !== null) {
    canvasW = norm.width;
  } else {
    const minNeededW = Math.max(leftPad + contentW + rightPad, rootNeedW + 64);
    canvasW = Math.min(chosen.maxW, Math.max(520, Math.ceil(minNeededW)));
  }

  // 垂直节奏
  let padTop = !isMultiRow && maxCols > 14 ? 18 : 20;
  let padBot = !isMultiRow && maxCols > 14 ? 18 : 20;
  let rootStem = 20;
  let leafDrop = 18;
  let rowGapBeforeBus = 24;

  const computeHeight = () => {
    const r0LeafY = padTop + rootH + rootStem + leafDrop;
    let bottom = r0LeafY + leafH;
    for (let r = 1; r < rowGroups.length; r += 1) {
      bottom = bottom + rowGapBeforeBus + leafDrop + leafH;
    }
    return Math.ceil(bottom + padBot);
  };

  let canvasH = computeHeight();
  // 仅对常规宽度内略偏扁的小图平滑微调；宽幅单排图保持自然垂直节奏不强行拉高
  if (
    canvasW <= STANDARD_CANVAS_W &&
    canvasW / canvasH > 2.14 &&
    canvasW / canvasH <= 2.45 &&
    norm.leafHeight === null
  ) {
    const targetH = Math.ceil(canvasW / 2.12);
    const deficit = targetH - canvasH;
    if (deficit > 0) {
      const addPad = Math.min(10, Math.ceil(deficit * 0.16));
      padTop += addPad;
      padBot += addPad;
      rootStem += Math.min(12, Math.ceil(deficit * 0.18));
      leafDrop += Math.min(10, Math.ceil(deficit * 0.16));
      const rem = targetH - computeHeight();
      if (rem > 0) {
        const extraLineStep = Math.min(
          leafFs * 1.4 - lineStep,
          maxLeafUnits > 1 ? rem / (rowGroups.length * (maxLeafUnits - 1)) : 0
        );
        if (extraLineStep > 0) {
          lineStep = +(lineStep + extraLineStep).toFixed(2);
        }
        leafPadY = Math.min(26, leafPadY + Math.ceil(Math.max(0, rem * 0.25)));
        leafH = Math.max(
          leafH,
          Math.ceil((maxLeafUnits - 1) * lineStep + leafFs + 2 * leafPadY)
        );
      }
      canvasH = computeHeight();
    }
  }

  // 折算高 <= 850 紧凑保护
  if (Math.round((620 * canvasH) / canvasW) > MAX_DISP_H && norm.leafHeight === null) {
    padTop = 14;
    padBot = 14;
    rootStem = 14;
    leafDrop = 14;
    rowGapBeforeBus = 16;
    lineStep = +(leafFs * 1.18).toFixed(2);
    leafPadY = 9;
    leafH = Math.ceil((maxLeafUnits - 1) * lineStep + leafFs + 2 * leafPadY);
    canvasH = computeHeight();
  }

  // 水平定位
  const availInnerW = canvasW - leftPad - rightPad;
  const contentStartX = leftPad + Math.max(0, (availInnerW - contentW) / 2);
  const actualTrunkX = isMultiRow ? Math.max(14, contentStartX - 18) : trunkX;

  const lines = [];
  const boxes = [];
  const texts = [];

  const rowLayouts = [];
  let curY = padTop + rootH;
  for (let r = 0; r < rowGroups.length; r += 1) {
    const busY = r === 0 ? curY + rootStem : curY + rowGapBeforeBus;
    const leafY = busY + leafDrop;
    const grp = rowGroups[r];
    const leaves = grp.map((item, c) => {
      const x = contentStartX + c * (leafW + gap);
      return {
        id: `leaf-${r}-${c}`,
        x,
        y: leafY,
        w: leafW,
        h: leafH,
        cx: x + leafW / 2,
        units: item.units,
      };
    });
    rowLayouts.push({ busY, leafY, leaves });
    curY = leafY + leafH;
  }

  const firstRow = rowLayouts[0].leaves;
  const rootCx = (firstRow[0].cx + firstRow[firstRow.length - 1].cx) / 2;
  const maxRootW = Math.min(canvasW - 48, Math.max(contentW, 420));
  const rootLines = wrapHorizontal(norm.root, maxRootW - 44, rootFs, true);
  const rootW = Math.max(
    220,
    Math.min(maxRootW, Math.ceil(Math.max(...rootLines.map((l) => measureTextPx(l, rootFs, true))) + 52))
  );
  const rootX = rootCx - rootW / 2;
  const rootY = padTop;

  // 1) 正交无箭头总线
  const r0BusY = rowLayouts[0].busY;
  const r0MidLeaf = firstRow.find((lf) => Math.abs(lf.cx - rootCx) < 0.5);
  if (firstRow.length === 1 && !isMultiRow) {
    lines.push({ x1: rootCx, y1: rootY + rootH, x2: rootCx, y2: firstRow[0].y });
  } else {
    if (r0MidLeaf) {
      lines.push({ x1: rootCx, y1: rootY + rootH, x2: rootCx, y2: r0MidLeaf.y });
    } else {
      lines.push({ x1: rootCx, y1: rootY + rootH, x2: rootCx, y2: r0BusY });
    }
    if (isMultiRow) {
      lines.push({
        x1: actualTrunkX,
        y1: rowLayouts[0].busY,
        x2: actualTrunkX,
        y2: rowLayouts[rowLayouts.length - 1].busY,
      });
    }
    for (let r = 0; r < rowLayouts.length; r += 1) {
      const rl = rowLayouts[r];
      const busStartX = isMultiRow ? actualTrunkX : rl.leaves[0].cx;
      const busEndX = rl.leaves[rl.leaves.length - 1].cx;
      if (Math.abs(busEndX - busStartX) > 0.5) {
        lines.push({ x1: busStartX, y1: rl.busY, x2: busEndX, y2: rl.busY });
      }
      for (const lf of rl.leaves) {
        if (r === 0 && r0MidLeaf && lf === r0MidLeaf) continue;
        lines.push({ x1: lf.cx, y1: rl.busY, x2: lf.cx, y2: lf.y });
      }
    }
  }

  // 2) 矩形框 + 3) 文字
  boxes.push({ id: 'root', role: 'root', x: rootX, y: rootY, w: rootW, h: rootH, sw: 1.8 });
  texts.push({
    forId: 'root',
    role: 'root',
    cx: rootCx,
    cy: rootY + rootH / 2,
    lines: rootLines,
    fontSize: rootFs,
    lineStep: +(rootFs * 1.32).toFixed(2),
    bold: true,
  });

  for (const rl of rowLayouts) {
    for (const lf of rl.leaves) {
      boxes.push({ id: lf.id, role: 'leaf', x: lf.x, y: lf.y, w: lf.w, h: lf.h, sw: 1.05 });
      texts.push({
        forId: lf.id,
        role: 'leaf',
        cx: lf.cx,
        cy: lf.y + lf.h / 2,
        lines: lf.units,
        fontSize: leafFs,
        lineStep,
        bold: false,
      });
    }
  }

  return {
    levels: 2,
    rowCounts,
    width: canvasW,
    height: canvasH,
    leafW,
    leafH,
    leafFs,
    moduleCount: 0,
    leafCount: leafItems.length,
    lines,
    boxes,
    texts,
  };
}

/** 3 级标准模式求解：顶层横框 → 一级模块横框（单排或多排按列对齐）→ 竖排叶节点长条框。 */
function solveThreeLevel(norm, rowCounts) {
  const preparedModules = norm.modules.map((m) => ({
    name: m.name,
    leaves: m.children.map((ch) => ({
      raw: ch,
      units: tokenizeVertical(ch),
    })),
  }));

  const rowGroups = sliceByRowCounts(preparedModules, rowCounts);
  const isMultiRow = rowGroups.length > 1;
  const maxCols = Math.max(...rowGroups.map((g) => g.length));

  const allLeaves = preparedModules.flatMap((m) => m.leaves);
  const maxLeafUnits = Math.max(1, ...allLeaves.map((lf) => lf.units.length));
  const maxUnitSpan = Math.max(
    1.0,
    ...allLeaves.flatMap((lf) => lf.units.map((u) => visualUnits(u)))
  );

  // 每列跨排最大叶节点数
  const colMaxLeaves = Array.from({ length: maxCols }, (_, c) => {
    let mx = 0;
    for (const grp of rowGroups) {
      if (c < grp.length) {
        mx = Math.max(mx, grp[c].leaves.length);
      }
    }
    return mx;
  });

  const totalSlotLeaves = colMaxLeaves.reduce((a, b) => a + b, 0);
  const isCompactWide = !isMultiRow && (maxCols > 5 || totalSlotLeaves > 18);
  const wLimit = norm.width ?? (isMultiRow ? STANDARD_CANVAS_W : MAX_SINGLE_ROW_W);
  const trunkX = 18;

  // 构建分档视觉参数：
  // - 单排常规小图（3～5 模块且 <=18 叶）：紧凑舒展，优先控制在 680～1080px
  // - 单排中大型宽幅图（6～12+ 模块，如 10 模块 39 叶）：紧凑清晰，叶宽 30px / 字号 14px，自适应展开最大化打印字号
  // - 单排超高密图（60+ 叶以上）：平滑递减叶宽/字号至 22～28px / 11～13px，保证绝不溢框与重叠
  // - 显式多排图：优先在 1100px 内排布，极端密集时再平滑扩宽兜底
  const presets = [];
  if (isMultiRow) {
    const multiBase = [
      { leafFs: 13.5, modFs: 14, rootFs: 17, leafGap: 8, modGap: 20, idealLeafW: 44, maxLeafW: 46, lineRatio: 1.26, leftPad: 36, rightPad: 18, maxModLines: 2 },
      { leafFs: 13, modFs: 13.5, rootFs: 16.5, leafGap: 7, modGap: 18, idealLeafW: 42, maxLeafW: 44, lineRatio: 1.25, leftPad: 36, rightPad: 18, maxModLines: 2 },
      { leafFs: 12.5, modFs: 13.5, rootFs: 16.5, leafGap: 6, modGap: 16, idealLeafW: 40, maxLeafW: 42, lineRatio: 1.24, leftPad: 36, rightPad: 18, maxModLines: 2 },
      { leafFs: 12, modFs: 13, rootFs: 16, leafGap: 5, modGap: 14, idealLeafW: 38, maxLeafW: 40, lineRatio: 1.22, leftPad: 36, rightPad: 18, maxModLines: 2 },
      { leafFs: 11.5, modFs: 12.5, rootFs: 15.5, leafGap: 4.5, modGap: 12, idealLeafW: 36, maxLeafW: 38, lineRatio: 1.2, leftPad: 36, rightPad: 18, maxModLines: 3 },
    ];
    for (const p of multiBase) {
      presets.push({ ...p, maxW: wLimit, preferSingleLineMod: true });
      presets.push({ ...p, maxW: wLimit, preferSingleLineMod: false });
    }
    if (norm.width === null) {
      presets.push(
        { leafFs: 13, modFs: 13, rootFs: 17, leafGap: 5, modGap: 14, idealLeafW: 30, maxLeafW: 34, lineRatio: 1.23, leftPad: 34, rightPad: 18, maxW: MAX_SINGLE_ROW_W, preferSingleLineMod: false, maxModLines: 2 },
        { leafFs: 12, modFs: 12, rootFs: 16.5, leafGap: 4, modGap: 12, idealLeafW: 26, maxLeafW: 30, lineRatio: 1.2, leftPad: 32, rightPad: 16, maxW: MAX_SINGLE_ROW_W, preferSingleLineMod: false, maxModLines: 3 }
      );
    }
  } else {
    const regularPresets = [
      { leafFs: 14, modFs: 14.5, rootFs: 17, leafGap: 14, modGap: 34, idealLeafW: 48, maxLeafW: 48, lineRatio: 1.27, leftPad: 26, rightPad: 26, maxW: 1080, preferSingleLineMod: true, maxModLines: 2 },
      { leafFs: 14, modFs: 14, rootFs: 17, leafGap: 10, modGap: 28, idealLeafW: 44, maxLeafW: 46, lineRatio: 1.26, leftPad: 26, rightPad: 26, maxW: 1080, preferSingleLineMod: true, maxModLines: 2 },
      { leafFs: 13.5, modFs: 14, rootFs: 17, leafGap: 8, modGap: 22, idealLeafW: 40, maxLeafW: 44, lineRatio: 1.25, leftPad: 24, rightPad: 24, maxW: STANDARD_CANVAS_W, preferSingleLineMod: false, maxModLines: 2 },
    ];
    const mediumWidePresets = [
      { leafFs: 14, modFs: 14, rootFs: 17.5, leafGap: 8, modGap: 20, idealLeafW: 38, maxLeafW: 40, lineRatio: 1.25, leftPad: 22, rightPad: 22, maxW: 1180, preferSingleLineMod: false, maxModLines: 2 },
      { leafFs: 14, modFs: 13.5, rootFs: 17.5, leafGap: 6, modGap: 18, idealLeafW: 34, maxLeafW: 36, lineRatio: 1.24, leftPad: 22, rightPad: 22, maxW: 1320, preferSingleLineMod: false, maxModLines: 2 },
    ];
    const largeWidePresets = [
      { leafFs: 14, modFs: 13, rootFs: 18, leafGap: 5, modGap: 16, idealLeafW: 30, maxLeafW: 32, lineRatio: 1.24, leftPad: 20, rightPad: 20, maxW: MAX_SINGLE_ROW_W, preferSingleLineMod: false, maxModLines: 2 },
      { leafFs: 13, modFs: 12.5, rootFs: 17.5, leafGap: 4.5, modGap: 14, idealLeafW: 28, maxLeafW: 30, lineRatio: 1.22, leftPad: 18, rightPad: 18, maxW: MAX_SINGLE_ROW_W, preferSingleLineMod: false, maxModLines: 2 },
      { leafFs: 12.5, modFs: 12, rootFs: 17, leafGap: 4, modGap: 12, idealLeafW: 26, maxLeafW: 28, lineRatio: 1.2, leftPad: 16, rightPad: 16, maxW: MAX_SINGLE_ROW_W, preferSingleLineMod: false, maxModLines: 2 },
      { leafFs: 12, modFs: 12, rootFs: 16.5, leafGap: 3.5, modGap: 10, idealLeafW: 24, maxLeafW: 26, lineRatio: 1.18, leftPad: 14, rightPad: 14, maxW: MAX_SINGLE_ROW_W, preferSingleLineMod: false, maxModLines: 2 },
      { leafFs: 11, modFs: 11.5, rootFs: 16, leafGap: 3, modGap: 9, idealLeafW: 22, maxLeafW: 24, lineRatio: 1.16, leftPad: 12, rightPad: 12, maxW: MAX_SINGLE_ROW_W, preferSingleLineMod: false, maxModLines: 3 },
    ];

    if (norm.width !== null) {
      for (const p of [...regularPresets, ...mediumWidePresets, ...largeWidePresets]) {
        presets.push({ ...p, maxW: norm.width });
      }
    } else if (maxCols <= 5 && totalSlotLeaves <= 18) {
      presets.push(...regularPresets, ...mediumWidePresets, ...largeWidePresets);
    } else if (maxCols <= 7 && totalSlotLeaves <= 28) {
      presets.push(...mediumWidePresets, ...largeWidePresets);
    } else {
      presets.push(...largeWidePresets);
    }
  }

  let solved = null;
  const useIdealLeafW = !isMultiRow && norm.width === null;

  for (const p of presets) {
    const availW = p.maxW - p.leftPad - p.rightPad;
    const minLeafW = Math.max(
      Math.min(24, p.idealLeafW),
      Math.ceil(maxUnitSpan * p.leafFs * 1.06 + 8)
    );
    const targetLeafW = Math.max(p.idealLeafW, minLeafW);
    const leafUpper = useIdealLeafW ? targetLeafW : p.maxLeafW;
    const leafFloor = useIdealLeafW ? targetLeafW : minLeafW;

    // 计算每列模块框所需的最小宽度（宽幅单排保护优雅 2 行不挤成 3 行）
    const colMinModW = Array.from({ length: maxCols }, (_, c) => {
      let minW = p.preferSingleLineMod ? 72 : 64;
      for (const grp of rowGroups) {
        if (c >= grp.length) continue;
        const m = grp[c];
        const hasMultiManualBreak = m.name.split('\n').length >= 3;
        const lineCap = hasMultiManualBreak ? 3 : (p.maxModLines ?? 3);
        const rawSingleW = measureTextPx(m.name.replace(/\n/g, ''), p.modFs, true);
        const target2LineW = Math.max(58, Math.ceil(rawSingleW * 0.56));
        const lines2 = wrapHorizontal(m.name, target2LineW, p.modFs, true, lineCap);
        const need2W = Math.ceil(
          Math.max(...lines2.map((l) => measureTextPx(l, p.modFs, true))) + 22
        );
        const needSingleW = Math.ceil(
          Math.max(...m.name.split('\n').map((l) => measureTextPx(l, p.modFs, true))) + 24
        );
        const singleThreshold = p.preferSingleLineMod ? 200 : 104;
        const modNeed =
          needSingleW <= singleThreshold && !m.name.includes('\n')
            ? needSingleW
            : Math.min(needSingleW, need2W);
        minW = Math.max(minW, modNeed);
      }
      return minW;
    });

    // 迭代分配全图统一叶宽 leafW 与各列槽宽 colSlotW
    const locked = new Set();
    let leafW = leafUpper;
    let feasible = false;

    for (let iter = 0; iter < maxCols + 2; iter += 1) {
      let fixedW = (maxCols - 1) * p.modGap;
      let flexLeafCount = 0;
      let flexGapCount = 0;

      for (let c = 0; c < maxCols; c += 1) {
        if (locked.has(c) || colMaxLeaves[c] === 0) {
          fixedW += colMinModW[c];
        } else {
          flexLeafCount += colMaxLeaves[c];
          flexGapCount += Math.max(0, colMaxLeaves[c] - 1);
        }
      }

      const remW = availW - fixedW - flexGapCount * p.leafGap;
      if (flexLeafCount > 0) {
        if (remW <= 0) {
          feasible = false;
          break;
        }
        leafW = Math.min(leafUpper, Math.floor(remW / flexLeafCount));
        if (leafW < leafFloor) {
          feasible = false;
          break;
        }
      } else {
        if (fixedW > availW) {
          feasible = false;
          break;
        }
        leafW = leafFloor;
      }

      // 检查是否有未锁定列的叶群总宽小于模块最小宽
      let changed = false;
      for (let c = 0; c < maxCols; c += 1) {
        if (locked.has(c) || colMaxLeaves[c] === 0) continue;
        const grpW = colMaxLeaves[c] * leafW + Math.max(0, colMaxLeaves[c] - 1) * p.leafGap;
        if (grpW < colMinModW[c]) {
          locked.add(c);
          changed = true;
        }
      }

      if (!changed) {
        feasible = true;
        break;
      }
    }

    if (!feasible) continue;

    const colSlotW = colMaxLeaves.map((cnt, c) => {
      const grpW = cnt > 0 ? cnt * leafW + Math.max(0, cnt - 1) * p.leafGap : 0;
      return Math.max(grpW, colMinModW[c]);
    });
    const totalContentW = colSlotW.reduce((a, b) => a + b, 0) + (maxCols - 1) * p.modGap;
    if (totalContentW <= availW + 0.5) {
      solved = { ...p, availW, leafW, colSlotW, totalContentW };
      break;
    }
  }

  if (!solved) {
    throw new Error(
      `模块与叶节点横向过密（单排最多 ${maxCols} 模块，合计槽叶 ${totalSlotLeaves} 个），无法在 ${wLimit}px 内清晰排布，请显式指定 rows 或 max_per_row 拆分为多排`
    );
  }

  let {
    leafFs,
    modFs,
    rootFs,
    leafGap,
    modGap,
    leafW,
    lineRatio,
    leftPad,
    rightPad,
    availW,
    colSlotW,
    totalContentW,
  } = solved;

  // 对每列模块进行最终折行与模块框宽度确定（优先保护优雅 1～2 行不挤成 3 行）
  const modLineMap = new Map();
  const colModW = colSlotW.map((slotW, c) => {
    const maxBoxW = Math.max(64, slotW);
    let maxNeedW = 0;
    for (let r = 0; r < rowGroups.length; r += 1) {
      if (c >= rowGroups[r].length) continue;
      const m = rowGroups[r][c];
      const hasMultiManualBreak = m.name.split('\n').length >= 3;
      const lineCap = hasMultiManualBreak ? 3 : (solved.maxModLines ?? 3);
      let wrapped = wrapHorizontal(m.name, maxBoxW - 18, modFs, true, lineCap);
      const maxLineW = Math.max(...wrapped.map((l) => measureTextPx(l, modFs, true)));
      if (lineCap === 2 && maxLineW > maxBoxW - 12) {
        wrapped = wrapHorizontal(m.name, maxBoxW - 18, modFs, true, 3);
      }
      modLineMap.set(`${r}-${c}`, wrapped);
      const needW = Math.ceil(
        Math.max(...wrapped.map((l) => measureTextPx(l, modFs, true))) + 20
      );
      maxNeedW = Math.max(maxNeedW, needW);
    }
    const targetW = Math.round(slotW * 0.88);
    return Math.min(maxBoxW, Math.max(maxNeedW, targetW));
  });

  // 如果所有列槽宽相近且统一宽度能装进最窄槽（或单排全列可统一），统一全图模块框宽度使其高度工整对称
  const maxModW = Math.max(...colModW);
  const minSlotW = Math.min(...colSlotW);
  if (maxModW <= minSlotW && maxModW - Math.min(...colModW) <= 28) {
    for (let c = 0; c < colModW.length; c += 1) {
      colModW[c] = maxModW;
    }
  }

  // 全图一级模块框统一高度（等高齐平）
  let maxModLines = 1;
  for (const lns of modLineMap.values()) {
    maxModLines = Math.max(maxModLines, lns.length);
  }
  const modLineStep = +(modFs * 1.32).toFixed(2);
  const modH =
    maxModLines === 1
      ? isMultiRow || isCompactWide
        ? 40
        : 44
      : Math.ceil(
          (maxModLines - 1) * modLineStep + modFs + (isMultiRow || isCompactWide ? 22 : 24)
        );

  // 全图叶节点框统一高度（等高顶底对齐）
  let lineStep = +(leafFs * lineRatio).toFixed(2);
  let leafPadY = isMultiRow || isCompactWide ? 12 : 14;
  let leafH =
    norm.leafHeight ??
    Math.max(
      Math.round(leafW * 2.1),
      Math.ceil((maxLeafUnits - 1) * lineStep + leafFs + 2 * leafPadY)
    );

  // 垂直间距节奏
  let padTop = isMultiRow ? 16 : isCompactWide ? 18 : 20;
  let padBot = isMultiRow ? 18 : isCompactWide ? 18 : 20;
  let rootStem = isMultiRow ? 18 : 22;
  let modDrop = isMultiRow ? 16 : isCompactWide ? 18 : 20;
  let leafStem = isMultiRow ? 14 : isCompactWide ? 15 : 16;
  let leafDrop = isMultiRow ? 14 : isCompactWide ? 15 : 16;
  let rowGapBeforeBus = 22;

  // 顶层根框初算
  const rootInitLines = wrapHorizontal(norm.root, Math.min(availW * 0.78, 720), rootFs, true);
  const rootLineStep = +(rootFs * 1.32).toFixed(2);
  const rootH =
    rootInitLines.length === 1
      ? Math.max(44, Math.ceil(rootFs + 28))
      : Math.ceil((rootInitLines.length - 1) * rootLineStep + rootFs + 24);
  const rootMinNeedW = Math.max(
    220,
    Math.ceil(Math.max(...rootInitLines.map((l) => measureTextPx(l, rootFs, true))) + 56)
  );

  const computeHeight = () => {
    let y = padTop + rootH;
    for (let r = 0; r < rowGroups.length; r += 1) {
      const busY = r === 0 ? y + rootStem : y + rowGapBeforeBus;
      const mY = busY + modDrop;
      const rowHasLeaves = rowGroups[r].some((m) => m.leaves.length > 0);
      y = rowHasLeaves ? mY + modH + leafStem + leafDrop + leafH : mY + modH;
    }
    return Math.ceil(y + padBot);
  };

  let canvasH = computeHeight();

  // 画布宽度最终确定：
  // - 单排常规小图：紧凑居中舒展至约 740~860px；
  // - 单排宽幅图：精确贴合全部模块与叶节点所需宽度，不留多余水平空白以最大化 A4 页面缩印字号；
  // - 显式多排图：优先贴合或铺满 1100px
  let canvasW;
  if (norm.width !== null) {
    canvasW = norm.width;
  } else {
    const rawTotalW = Math.max(leftPad + totalContentW + rightPad, rootMinNeedW + 64);
    if (!isMultiRow && !isCompactWide && rawTotalW < 780) {
      const targetCompactW = Math.min(
        860,
        Math.max(rawTotalW + 48, Math.min(780, Math.floor(canvasH * 2.08)))
      );
      canvasW = Math.min(STANDARD_CANVAS_W, Math.ceil(Math.max(rawTotalW, targetCompactW)));
    } else if (isMultiRow && rawTotalW >= 1020 && rawTotalW <= STANDARD_CANVAS_W) {
      canvasW = STANDARD_CANVAS_W;
    } else {
      canvasW = Math.min(solved.maxW, Math.ceil(rawTotalW));
    }
  }

  // 仅对常规宽度内略偏扁的小图适度舒展垂直节奏；宽幅单排图保持自然修长比例不强行拉伸
  if (
    !isCompactWide &&
    canvasW <= STANDARD_CANVAS_W &&
    canvasW / canvasH > 2.15 &&
    canvasW / canvasH <= 2.45 &&
    norm.leafHeight === null
  ) {
    const targetH = Math.ceil(canvasW / 2.12);
    const deficit = targetH - canvasH;
    if (deficit > 0) {
      const addPad = Math.min(8, Math.ceil(deficit * 0.14));
      padTop += addPad;
      padBot += addPad;
      rootStem += Math.min(10, Math.ceil(deficit * 0.15));
      modDrop += Math.min(10, Math.ceil(deficit * 0.15));
      leafStem += Math.min(8, Math.ceil(deficit * 0.12));
      leafDrop += Math.min(8, Math.ceil(deficit * 0.12));
      const rem = targetH - computeHeight();
      if (rem > 0) {
        const extraStep = Math.min(
          leafFs * 1.4 - lineStep,
          maxLeafUnits > 1 ? rem / (rowGroups.length * (maxLeafUnits - 1)) : 0
        );
        if (extraStep > 0) {
          lineStep = +(lineStep + extraStep).toFixed(2);
        }
        leafPadY = Math.min(24, leafPadY + Math.ceil(Math.max(0, rem * 0.25)));
        leafH = Math.max(
          leafH,
          Math.ceil((maxLeafUnits - 1) * lineStep + leafFs + 2 * leafPadY)
        );
      }
      canvasH = computeHeight();
    }
  }

  // 若多排总高折算超过 850px 红线，紧凑化纵向间距
  if (Math.round((620 * canvasH) / canvasW) > MAX_DISP_H && norm.leafHeight === null) {
    padTop = 12;
    padBot = 12;
    rootStem = 14;
    modDrop = 14;
    leafStem = 11;
    leafDrop = 11;
    rowGapBeforeBus = 16;
    lineStep = +(leafFs * 1.18).toFixed(2);
    leafPadY = 9;
    leafH = Math.ceil((maxLeafUnits - 1) * lineStep + leafFs + 2 * leafPadY);
    canvasH = computeHeight();
  }

  // 计算各列绝对 X 中心（在可用区内水平居中，单排绝对居中，多排左侧主干线紧邻内容左缘保持 18px 黄金距离）
  const availInnerW = canvasW - leftPad - rightPad;
  const contentStartX = leftPad + Math.max(0, (availInnerW - totalContentW) / 2);
  const actualTrunkX = isMultiRow ? Math.max(14, contentStartX - 18) : trunkX;
  const colLefts = [];
  const colCenters = [];
  let cxAcc = contentStartX;
  for (let c = 0; c < maxCols; c += 1) {
    colLefts.push(cxAcc);
    colCenters.push(cxAcc + colSlotW[c] / 2);
    cxAcc += colSlotW[c] + modGap;
  }

  // 构建各排模块框与叶节点框的精确坐标
  const rowLayouts = [];
  let curY = padTop + rootH;
  for (let r = 0; r < rowGroups.length; r += 1) {
    const busY = r === 0 ? curY + rootStem : curY + rowGapBeforeBus;
    const mY = busY + modDrop;
    const leafBusY = mY + modH + leafStem;
    const leafY = leafBusY + leafDrop;
    const grp = rowGroups[r];
    let rowHasLeaves = false;

    const mods = grp.map((m, c) => {
      const mCx = colCenters[c];
      const mW = colModW[c];
      const mX = mCx - mW / 2;
      const cnt = m.leaves.length;
      if (cnt > 0) rowHasLeaves = true;
      const grpW = cnt > 0 ? cnt * leafW + Math.max(0, cnt - 1) * leafGap : 0;
      const lfStartX = mCx - grpW / 2;
      const leaves = m.leaves.map((lf, li) => {
        const lx = lfStartX + li * (leafW + leafGap);
        return {
          id: `leaf-${r}-${c}-${li}`,
          x: lx,
          y: leafY,
          w: leafW,
          h: leafH,
          cx: lx + leafW / 2,
          units: lf.units,
        };
      });
      return {
        id: `mod-${r}-${c}`,
        x: mX,
        y: mY,
        w: mW,
        h: modH,
        cx: mCx,
        lines: modLineMap.get(`${r}-${c}`) || [m.name],
        leaves,
      };
    });

    rowLayouts.push({ busY, modY: mY, leafBusY, leafY, mods, rowHasLeaves });
    curY = rowHasLeaves ? leafY + leafH : mY + modH;
  }

  // 顶层根框水平居中于第 1 排模块群对称中心（奇数模块且正中模块近中心时直接吸附对齐形成十字直通）
  const r0Mods = rowLayouts[0].mods;
  const symCx = (r0Mods[0].cx + r0Mods[r0Mods.length - 1].cx) / 2;
  const maxRootW = Math.min(canvasW - 48, Math.max(totalContentW * 0.78, 360));
  const rootLines = wrapHorizontal(norm.root, maxRootW - 44, rootFs, true);
  const rootW = Math.max(
    220,
    Math.min(maxRootW, Math.ceil(Math.max(...rootLines.map((l) => measureTextPx(l, rootFs, true))) + 56))
  );
  let rootCx = symCx;
  if (r0Mods.length >= 3 && r0Mods.length % 2 === 1) {
    const midMod = r0Mods[Math.floor(r0Mods.length / 2)];
    if (
      Math.abs(midMod.cx - symCx) <= 40 &&
      midMod.cx - rootW / 2 >= 20 &&
      midMod.cx + rootW / 2 <= canvasW - 20
    ) {
      rootCx = midMod.cx;
    }
  }
  const rootX = rootCx - rootW / 2;
  const rootY = padTop;

  // ==================== 1) 收集全部正交无箭头连线 ====================
  const lines = [];
  const r0BusY = rowLayouts[0].busY;
  const r0MidMod = r0Mods.find((m) => Math.abs(m.cx - rootCx) < 0.5);

  if (!isMultiRow && r0Mods.length === 1) {
    lines.push({ x1: rootCx, y1: rootY + rootH, x2: rootCx, y2: r0Mods[0].y });
  } else {
    // 根框下竖线（若第 1 排有模块与根中心对齐则直通呈十字交叉）
    if (r0MidMod) {
      lines.push({ x1: rootCx, y1: rootY + rootH, x2: rootCx, y2: r0MidMod.y });
    } else {
      lines.push({ x1: rootCx, y1: rootY + rootH, x2: rootCx, y2: r0BusY });
    }
    // 多排模式左侧外通道垂直主干线
    if (isMultiRow) {
      lines.push({
        x1: actualTrunkX,
        y1: rowLayouts[0].busY,
        x2: actualTrunkX,
        y2: rowLayouts[rowLayouts.length - 1].busY,
      });
    }
    // 各排水平横总线及下接各模块框顶边竖支线
    for (let r = 0; r < rowLayouts.length; r += 1) {
      const rl = rowLayouts[r];
      const busStartX = isMultiRow ? actualTrunkX : rl.mods[0].cx;
      const busEndX = rl.mods[rl.mods.length - 1].cx;
      if (Math.abs(busEndX - busStartX) > 0.5) {
        lines.push({ x1: busStartX, y1: rl.busY, x2: busEndX, y2: rl.busY });
      }
      for (const m of rl.mods) {
        if (r === 0 && r0MidMod && m === r0MidMod) continue;
        lines.push({ x1: m.cx, y1: rl.busY, x2: m.cx, y2: m.y });
      }
    }
  }

  // 每个一级模块框到正下方叶节点群的正交分叉总线
  for (const rl of rowLayouts) {
    for (const m of rl.mods) {
      const k = m.leaves.length;
      if (k === 0) continue;
      if (k === 1) {
        lines.push({ x1: m.cx, y1: m.y + m.h, x2: m.leaves[0].cx, y2: m.leaves[0].y });
        continue;
      }
      // 水平分叉横总线
      lines.push({
        x1: m.leaves[0].cx,
        y1: rl.leafBusY,
        x2: m.leaves[k - 1].cx,
        y2: rl.leafBusY,
      });
      // 奇数个叶节点时中间竖线直通呈十字交叉；偶数个叶节点时呈倒 T 分叉
      const midLeaf = m.leaves.find((lf) => Math.abs(lf.cx - m.cx) < 0.5);
      if (midLeaf) {
        lines.push({ x1: m.cx, y1: m.y + m.h, x2: midLeaf.cx, y2: midLeaf.y });
      } else {
        lines.push({ x1: m.cx, y1: m.y + m.h, x2: m.cx, y2: rl.leafBusY });
      }
      for (const lf of m.leaves) {
        if (midLeaf && lf === midLeaf) continue;
        lines.push({ x1: lf.cx, y1: rl.leafBusY, x2: lf.cx, y2: lf.y });
      }
    }
  }

  // ==================== 2) 收集全部矩形框与文字 ====================
  const boxes = [];
  const texts = [];

  boxes.push({ id: 'root', role: 'root', x: rootX, y: rootY, w: rootW, h: rootH, sw: 1.8 });
  texts.push({
    forId: 'root',
    role: 'root',
    cx: rootCx,
    cy: rootY + rootH / 2,
    lines: rootLines,
    fontSize: rootFs,
    lineStep: rootLineStep,
    bold: true,
  });

  for (const rl of rowLayouts) {
    for (const m of rl.mods) {
      boxes.push({ id: m.id, role: 'module', x: m.x, y: m.y, w: m.w, h: m.h, sw: 1.4 });
      texts.push({
        forId: m.id,
        role: 'module',
        cx: m.cx,
        cy: m.y + m.h / 2,
        lines: m.lines,
        fontSize: modFs,
        lineStep: modLineStep,
        bold: true,
      });
      for (const lf of m.leaves) {
        boxes.push({ id: lf.id, role: 'leaf', x: lf.x, y: lf.y, w: lf.w, h: lf.h, sw: 1.05 });
        texts.push({
          forId: lf.id,
          role: 'leaf',
          cx: lf.cx,
          cy: lf.y + lf.h / 2,
          lines: lf.units,
          fontSize: leafFs,
          lineStep,
          bold: false,
        });
      }
    }
  }

  return {
    levels: 3,
    rowCounts,
    width: canvasW,
    height: canvasH,
    leafW,
    leafH,
    leafFs,
    moduleCount: preparedModules.length,
    leafCount: allLeaves.length,
    lines,
    boxes,
    texts,
  };
}

function buildCompositionSvg(raw) {
  const norm = normalizeData(raw);
  // 默认全单排横向完全排列；仅当用户在 JSON 中显式指定 rows 或 max_per_row 时才折为多排
  let counts;
  if (norm.rows) {
    counts = norm.rows;
  } else if (norm.maxPerRow) {
    counts = splitBalanced(norm.modules.length, norm.maxPerRow);
  } else {
    counts = [norm.modules.length];
  }

  const layout = norm.isTwoLevel ? solveTwoLevel(norm, counts) : solveThreeLevel(norm, counts);

  const svgLines = [];
  // 先画正交连线（位于框下层，square 端帽贴齐拐角且端口被框边洁净遮盖）
  for (const ln of layout.lines) {
    svgLines.push(
      `  <line x1="${fmt(ln.x1)}" y1="${fmt(ln.y1)}" x2="${fmt(ln.x2)}" y2="${fmt(
        ln.y2
      )}" stroke="#000000" stroke-width="1.2" stroke-linecap="square"/>`
    );
  }
  // 再画纯白底纯黑直角矩形框
  for (const b of layout.boxes) {
    svgLines.push(
      `  <rect data-box-id="${esc(b.id)}" data-role="${b.role}" x="${fmt(b.x)}" y="${fmt(
        b.y
      )}" width="${fmt(b.w)}" height="${fmt(
        b.h
      )}" fill="#ffffff" stroke="#000000" stroke-width="${fmt(b.sw)}"/>`
    );
  }
  // 最后画文字（每个框内单独一个 <text>，内部每行/每字一个 <tspan>，确保 100% Visio 原生归并）
  for (const t of layout.texts) {
    const n = t.lines.length;
    const fw = t.bold ? '700' : '400';
    const firstY = t.cy + (0 - (n - 1) / 2) * t.lineStep + BASELINE_SHIFT * t.fontSize;
    const tspans = t.lines
      .map((lineText, idx) => {
        const y = t.cy + (idx - (n - 1) / 2) * t.lineStep + BASELINE_SHIFT * t.fontSize;
        return `<tspan x="${fmt(t.cx)}" y="${fmt(y)}">${esc(lineText)}</tspan>`;
      })
      .join('');
    svgLines.push(
      `  <text data-for="${esc(t.forId)}" data-role="${t.role}" x="${fmt(t.cx)}" y="${fmt(
        firstY
      )}" text-anchor="middle" font-size="${fmt(t.fontSize)}" font-weight="${fw}" fill="#000000">${tspans}</text>`
    );
  }

  const svgXml = [
    `<svg viewBox="0 0 ${layout.width} ${layout.height}" width="${layout.width}" height="${layout.height}" xmlns="http://www.w3.org/2000/svg">`,
    ...svgLines,
    '</svg>',
  ].join('\n');

  return { norm, layout, svgXml };
}

function buildHtml(norm, layout, svgXml) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>${esc(norm.title)}</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #000000;
    font-family: ${norm.fontFamily};
  }
  .diagram {
    width: ${layout.width}px;
    height: ${layout.height}px;
    background: #ffffff;
  }
  svg {
    display: block;
    width: ${layout.width}px;
    height: ${layout.height}px;
    background: #ffffff;
    font-family: ${norm.fontFamily};
  }
</style>
</head>
<body>
<div class="diagram" id="composition-diagram">
${svgXml}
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
    console.error(`错误：找不到组成图定义文件 ${opts.dataPath}`);
    process.exit(2);
  }

  const raw = JSON.parse(fs.readFileSync(opts.dataPath, 'utf-8'));
  const { norm, layout, svgXml } = buildCompositionSvg(raw);
  const htmlOut = buildHtml(norm, layout, svgXml);

  fs.mkdirSync(path.dirname(opts.htmlPath), { recursive: true });
  fs.writeFileSync(opts.htmlPath, htmlOut, 'utf-8');
  console.log(`已生成 HTML：${opts.htmlPath}`);

  const preIssues = [];
  const infoNotes = [];
  const isSingleRow = layout.rowCounts.length === 1;
  const estDispH = Math.round((620 * layout.height) / layout.width);
  const estRatio = +Math.max(layout.width / layout.height, layout.height / layout.width).toFixed(2);
  if (layout.width > MAX_SINGLE_ROW_W) {
    preIssues.push(`画布宽 ${layout.width}px 超过单排最大上限 ${MAX_SINGLE_ROW_W}px`);
  } else if (isSingleRow && (layout.width > STANDARD_CANVAS_W || estRatio > MAX_RATIO)) {
    infoNotes.push(
      `宽幅单排提示：单排横向完全展开画布 ${layout.width}x${layout.height}px（宽高比 ${estRatio}），超过常规 ${STANDARD_CANVAS_W}px / ${MAX_RATIO} 参考线属宽幅单排正常范围；如需折排可在 JSON 显式设置 rows 或 max_per_row`
    );
  } else if (!isSingleRow) {
    if (layout.width > STANDARD_CANVAS_W && norm.width === null) {
      infoNotes.push(
        `多排宽幅提示：当前多排画布宽 ${layout.width}px（宽高比 ${estRatio}），超过常规 ${STANDARD_CANVAS_W}px 参考线`
      );
    }
    if (estRatio > MAX_RATIO) {
      preIssues.push(`多排画布宽高比 ${estRatio} 超过 ${MAX_RATIO} 红线`);
    }
  }
  if (estDispH > MAX_DISP_H) {
    preIssues.push(`折算 620 宽排版高 ${estDispH}px 超过 ${MAX_DISP_H}px 红线`);
  }

  if (opts.noPng) {
    console.log(
      `结构汇总：${layout.levels} 级纵向组成图 | ${layout.rowCounts.length} 排 [${layout.rowCounts.join(
        ', '
      )}] | 模块 ${layout.moduleCount} | 叶节点 ${layout.leafCount} | 叶框 ${layout.leafW}x${layout.leafH}px (字号 ${layout.leafFs}px)`
    );
    const ratioNote = isSingleRow ? '单排自适应' : `红线 <=${MAX_RATIO}`;
    console.log(
      `画布尺寸：SVG ${layout.width}x${layout.height}px | 折算 620 宽排版高 ${estDispH}px (红线 <=${MAX_DISP_H}) | 宽高比 ${estRatio} (${ratioNote})`
    );
    for (const note of infoNotes) console.log(note);
    if (preIssues.length) {
      console.error('发现几何告警：');
      for (const msg of preIssues) console.error(`  - ${msg}`);
      process.exitCode = 1;
    }
    return;
  }

  fs.mkdirSync(path.dirname(opts.pngPath), { recursive: true });
  const browser = await launchBrowser();
  let report;
  try {
    const context = await browser.newContext({
      viewport: { width: layout.width + 60, height: layout.height + 60 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(opts.htmlPath).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);

    report = await page.evaluate(
      ({ canvasW, canvasH }) => {
        const svg = document.querySelector('.diagram svg');
        const sr = svg.getBoundingClientRect();
        const issues = [];

        const boxMap = new Map();
        const rects = [];
        for (const el of svg.querySelectorAll('rect[data-box-id]')) {
          const id = el.getAttribute('data-box-id');
          const role = el.getAttribute('data-role') || '';
          const r = el.getBoundingClientRect();
          const b = {
            id,
            role,
            left: r.left - sr.left,
            right: r.right - sr.left,
            top: r.top - sr.top,
            bottom: r.bottom - sr.top,
            w: r.width,
            h: r.height,
          };
          boxMap.set(id, b);
          rects.push(b);
          if (b.left < -0.5 || b.right > canvasW + 0.5 || b.top < -0.5 || b.bottom > canvasH + 0.5) {
            issues.push(`矩形框越界画布: ${id} [${b.left.toFixed(1)}, ${b.top.toFixed(1)}, ${b.right.toFixed(1)}, ${b.bottom.toFixed(1)}]`);
          }
        }

        // 1. 检查所有矩形框无重叠且保留间距
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            const a = rects[i];
            const b = rects[j];
            const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (overlapX > -1.5 && overlapY > -1.5) {
              issues.push(`矩形框重叠或贴死: ${a.id} 与 ${b.id} (overlapX=${overlapX.toFixed(1)}, overlapY=${overlapY.toFixed(1)})`);
            }
          }
        }

        // 2. 检查所有文本完整落在宿主矩形框内且无贴边、竖排行距合规
        let minPadX = Infinity;
        let minPadY = Infinity;
        for (const tEl of svg.querySelectorAll('text[data-for]')) {
          const forId = tEl.getAttribute('data-for');
          const role = tEl.getAttribute('data-role') || '';
          const txt = tEl.textContent.trim();
          const tr = tEl.getBoundingClientRect();
          const tl = tr.left - sr.left;
          const tRight = tr.right - sr.left;
          const tt = tr.top - sr.top;
          const tb = tr.bottom - sr.top;

          if (tl < 0 || tRight > canvasW || tt < 0 || tb > canvasH) {
            issues.push(`文字越界画布: ${forId} "${txt}"`);
          }

          const box = boxMap.get(forId);
          if (!box) {
            issues.push(`文字缺少对应矩形框: ${forId} "${txt}"`);
            continue;
          }

          const padL = tl - box.left;
          const padR = box.right - tRight;
          const padT = tt - box.top;
          const padB = box.bottom - tb;
          minPadX = Math.min(minPadX, padL, padR);
          minPadY = Math.min(minPadY, padT, padB);

          const reqX = role === 'leaf' ? 2.5 : 5.0;
          const reqY = role === 'leaf' ? 3.5 : 3.5;
          if (padL < reqX || padR < reqX) {
            issues.push(
              `文字水平溢出或贴边: ${forId} "${txt}" (左距=${padL.toFixed(1)}px, 右距=${padR.toFixed(1)}px, 要求>=${reqX}px)`
            );
          }
          if (padT < reqY || padB < reqY) {
            issues.push(
              `文字垂直溢出或贴边: ${forId} "${txt}" (上距=${padT.toFixed(1)}px, 下距=${padB.toFixed(1)}px, 要求>=${reqY}px)`
            );
          }

          // 检查居中对齐偏差
          const textCy = (tt + tb) / 2;
          const boxCy = (box.top + box.bottom) / 2;
          if (Math.abs(textCy - boxCy) > 5.0) {
            issues.push(
              `文字垂直居中偏差过大: ${forId} "${txt}" (偏差=${(textCy - boxCy).toFixed(1)}px)`
            );
          }

          // 检查竖排叶节点 tspan 垂直步长（确保兼容 Visio 0.55*size 换行阈值）
          if (role === 'leaf') {
            const fs = parseFloat(tEl.getAttribute('font-size')) || 12;
            const tspans = [...tEl.querySelectorAll('tspan')];
            let prevCy = null;
            for (const sp of tspans) {
              const spR = sp.getBoundingClientRect();
              const spCy = (spR.top + spR.bottom) / 2 - sr.top;
              if (prevCy !== null && spCy - prevCy < fs * 1.1) {
                issues.push(
                  `叶节点竖排行距过小: ${forId} "${sp.textContent}" step=${(spCy - prevCy).toFixed(1)}px (<${(fs * 1.1).toFixed(1)}px)`
                );
              }
              prevCy = spCy;
            }
          }
        }

        // 3. 检查连线不越界画布且不穿过任何矩形框内部
        for (const ln of svg.querySelectorAll('line')) {
          const x1 = parseFloat(ln.getAttribute('x1'));
          const y1 = parseFloat(ln.getAttribute('y1'));
          const x2 = parseFloat(ln.getAttribute('x2'));
          const y2 = parseFloat(ln.getAttribute('y2'));

          if (
            Math.min(x1, x2) < 0 ||
            Math.max(x1, x2) > canvasW ||
            Math.min(y1, y2) < 0 ||
            Math.max(y1, y2) > canvasH
          ) {
            issues.push(`连线越界画布: (${x1},${y1})->(${x2},${y2})`);
          }

          const isVert = Math.abs(x1 - x2) < 0.5;
          const isHoriz = Math.abs(y1 - y2) < 0.5;
          const lx0 = Math.min(x1, x2);
          const lx1 = Math.max(x1, x2);
          const ly0 = Math.min(y1, y2);
          const ly1 = Math.max(y1, y2);

          for (const b of rects) {
            // 排除恰巧停在框边上的端点，检查线段内部是否穿过框内部
            if (isVert) {
              const x = (x1 + x2) / 2;
              if (x > b.left + 1.0 && x < b.right - 1.0) {
                const segTop = ly0 + 1.0;
                const segBot = ly1 - 1.0;
                if (segTop < b.bottom - 1.0 && segBot > b.top + 1.0) {
                  issues.push(`竖连线穿过矩形框 ${b.id}: x=${x.toFixed(1)} y=[${ly0.toFixed(1)},${ly1.toFixed(1)}]`);
                }
              }
            } else if (isHoriz) {
              const y = (y1 + y2) / 2;
              if (y > b.top + 1.0 && y < b.bottom - 1.0) {
                const segLeft = lx0 + 1.0;
                const segRight = lx1 - 1.0;
                if (segLeft < b.right - 1.0 && segRight > b.left + 1.0) {
                  issues.push(`横连线穿过矩形框 ${b.id}: y=${y.toFixed(1)} x=[${lx0.toFixed(1)},${lx1.toFixed(1)}]`);
                }
              }
            }
          }
        }

        return {
          issues,
          minPadX: Number.isFinite(minPadX) ? +minPadX.toFixed(1) : 0,
          minPadY: Number.isFinite(minPadY) ? +minPadY.toFixed(1) : 0,
          boxCount: rects.length,
        };
      },
      { canvasW: layout.width, canvasH: layout.height }
    );

    await page.locator('.diagram').screenshot({ path: opts.pngPath, type: 'png' });
  } finally {
    await browser.close();
  }

  const pngSize = readPngSize(opts.pngPath);
  const dispH = Math.round((620 * pngSize.height) / pngSize.width);
  const ratio = +Math.max(pngSize.width / pngSize.height, pngSize.height / pngSize.width).toFixed(2);
  const allIssues = [...preIssues, ...report.issues];
  if (pngSize.width > MAX_SINGLE_ROW_W * 2) {
    allIssues.push(`2x PNG 宽 ${pngSize.width}px 超过单排最大上限 ${MAX_SINGLE_ROW_W * 2}px`);
  }

  console.log(`已生成 PNG ：${opts.pngPath}`);
  console.log(
    `结构汇总：${layout.levels} 级纵向组成图 | ${layout.rowCounts.length} 排 [${layout.rowCounts.join(
      ', '
    )}] | 模块 ${layout.moduleCount} | 叶节点 ${layout.leafCount} | 叶框 ${layout.leafW}x${layout.leafH}px (字号 ${layout.leafFs}px)`
  );
  const ratioNote = isSingleRow ? '单排自适应' : `红线 <=${MAX_RATIO}`;
  console.log(
    `画布尺寸：SVG ${layout.width}x${layout.height}px | PNG ${pngSize.width}x${pngSize.height}px | 折算 620 宽排版高 ${dispH}px (红线 <=${MAX_DISP_H}) | 宽高比 ${ratio} (${ratioNote})`
  );
  console.log(
    `几何实测：共检 ${report.boxCount} 框 | 最小水平内边距 ${report.minPadX}px | 最小垂直内边距 ${report.minPadY}px`
  );
  for (const note of infoNotes) console.log(note);

  if (allIssues.length) {
    console.error('发现几何告警：');
    for (const msg of allIssues) console.error(`  - ${msg}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`错误：${err.message}`);
  process.exit(1);
});
