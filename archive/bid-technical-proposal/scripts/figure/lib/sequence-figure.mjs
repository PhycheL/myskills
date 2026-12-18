/**
 * 时序图：参与者从左到右排，消息自上而下排；片段（alt、opt、loop）与注释按书写顺序占一段高度。
 *
 * 横向间距由约束决定：相邻参与者的框不相碰，每条消息的文字放得进两条生命线之间，
 * 自调用的文字放得进本条与右邻生命线之间。所有约束都从左指向右，按参与者顺序扫一遍即得各生命线的位置。
 */
import { checkArray, checkBoolean, checkEnum, checkId, checkKeys, checkString, isPlainObject } from './definition-check.mjs';
import { CYLINDER_CAP, NAME_LINE, NAME_SIZE, TEXT_LINE, TEXT_SIZE, cylinderHtml, hLine, lineEnd, polyline, px, slantLine, textLines, vLine } from './html-kit.mjs';
import { blockWidth, lineCharCount, splitLines, textWidth } from './text-metrics.mjs';

const PAD = 12;
const PART_PAD_X = 14;
const PART_PAD_Y = 8;
const PART_MIN_W = 96;
const PART_GAP = 28;
const MSG_GAP_TOP = 8;
const LABEL_GAP = 3;
const MSG_GAP_BOTTOM = 8;
const MSG_MIN_SPAN = 48;
const LABEL_MARGIN = 14;
const SELF_W = 30;
const SELF_H = 18;
const SELF_LABEL_X = 6;
const NOTE_PAD_X = 10;
const NOTE_PAD_Y = 6;
const NOTE_OVERHANG = 18;
const NOTE_FOLD = 9;
const FRAG_PAD = 14;
const FRAG_TAB_H = 20;
const FRAG_TAB_PAD = 8;
const FRAG_CUT = 6;
const LIFELINE_TAIL = 14;

const FRAGMENT_LIST = ['alt', 'opt', 'loop'];
const PARTICIPANT_KIND_LIST = ['actor', 'database'];
const MAX_PARTICIPANT = 7;
const MAX_LINE_CHARS = 12;

/**
 * 检查时序图定义。
 * @param {object} definition 定义
 * @param {object} issue 问题清单
 * @returns {void}
 */
export function checkSequence(definition, issue) {
  checkKeys(definition, '', ['type', 'title', 'autonumber', 'participants', 'messages'], issue);
  checkBoolean(definition, 'autonumber', '', issue);
  if (!checkArray(definition, 'participants', '', issue) || !checkArray(definition, 'messages', '', issue)) return;
  const id_set = new Set();
  definition.participants.forEach((participant, index) => {
    const path = `participants[${index}]`;
    if (!isPlainObject(participant)) return issue.error(path, '应为对象');
    checkKeys(participant, path, ['id', 'name', 'kind', 'stereotype'], issue);
    checkId(participant, path, id_set, issue);
    checkString(participant, 'name', path, issue, { required: true });
    checkEnum(participant, 'kind', path, PARTICIPANT_KIND_LIST, issue);
    checkString(participant, 'stereotype', path, issue);
    if (participant.stereotype && /[«»<>]/.test(participant.stereotype)) issue.error(`${path}.stereotype`, '只写构造型名称，不写书名号或尖括号，脚本会加 «»');
  });
  if (definition.participants.length > MAX_PARTICIPANT) issue.warn('participants', `参与者 ${definition.participants.length} 个，超过 ${MAX_PARTICIPANT} 个时宜拆图`);
  checkItems(definition.messages, 'messages', id_set, issue);
}

/**
 * 逐条检查消息、片段与注释（片段里可以再套片段）。
 * @param {Array} item_list 条目
 * @param {string} path 路径
 * @param {Set<string>} id_set 参与者标识
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkItems(item_list, path, id_set, issue) {
  item_list.forEach((item, index) => {
    const item_path = `${path}[${index}]`;
    if (!isPlainObject(item)) return issue.error(item_path, '应为对象');
    if (item.fragment !== undefined) {
      if (!checkEnum(item, 'fragment', item_path, FRAGMENT_LIST, issue)) return;
      if (item.fragment === 'alt') {
        checkKeys(item, item_path, ['fragment', 'branches'], issue);
        if (!checkArray(item, 'branches', item_path, issue)) return;
        item.branches.forEach((branch, branch_index) => {
          const branch_path = `${item_path}.branches[${branch_index}]`;
          if (!isPlainObject(branch)) return issue.error(branch_path, '应为对象');
          checkKeys(branch, branch_path, ['guard', 'messages'], issue);
          checkGuard(branch, branch_path, issue);
          if (checkArray(branch, 'messages', branch_path, issue)) checkItems(branch.messages, `${branch_path}.messages`, id_set, issue);
        });
        if (item.branches.length < 2) issue.warn(item_path, 'alt 只有一个分支，用 opt 更合适');
      } else {
        checkKeys(item, item_path, ['fragment', 'guard', 'messages'], issue);
        checkGuard(item, item_path, issue);
        if (checkArray(item, 'messages', item_path, issue)) checkItems(item.messages, `${item_path}.messages`, id_set, issue);
      }
      return;
    }
    if (item.note !== undefined) {
      checkKeys(item, item_path, ['note', 'over'], issue);
      checkString(item, 'note', item_path, issue, { required: true });
      if (!checkArray(item, 'over', item_path, issue)) return;
      if (item.over.length > 2) issue.error(`${item_path}.over`, '写一个参与者，或横跨范围的首尾两个参与者');
      for (const id of item.over) if (!id_set.has(id)) issue.error(`${item_path}.over`, `没有参与者“${id}”`);
      checkLineLength(item.note, `${item_path}.note`, issue);
      return;
    }
    checkKeys(item, item_path, ['from', 'to', 'text', 'kind'], issue);
    for (const key of ['from', 'to']) {
      if (checkString(item, key, item_path, issue, { required: true }) && !id_set.has(item[key])) issue.error(`${item_path}.${key}`, `没有参与者“${item[key]}”`);
    }
    checkString(item, 'text', item_path, issue, { required: true });
    checkEnum(item, 'kind', item_path, ['call', 'return'], issue);
    if (item.kind === 'return' && item.from === item.to) issue.error(item_path, '返回消息不能发给自己');
    if (typeof item.text === 'string') checkLineLength(item.text, `${item_path}.text`, issue);
  });
}

/**
 * 检查片段守卫：必填，不带方括号（脚本会加）。
 * @param {object} object 片段或分支
 * @param {string} path 路径
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkGuard(object, path, issue) {
  if (checkString(object, 'guard', path, issue, { required: true }) && /^\[|\]$/.test(object.guard)) {
    issue.error(`${path}.guard`, '守卫不用写方括号，脚本会加');
  }
}

/**
 * 每行字数超过建议值时提示。
 * @param {string} text 文字
 * @param {string} path 路径
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkLineLength(text, path, issue) {
  for (const line of splitLines(text)) {
    if (lineCharCount(line) > MAX_LINE_CHARS) issue.warn(path, `“${line}”超过 ${MAX_LINE_CHARS} 个字，用 \\n 按词换行`);
  }
}

/**
 * 参与者框里的文字行。
 * @param {object} participant 参与者
 * @returns {Array<{ text: string, size: number }>} 各行
 */
function participantLines(participant) {
  const stereotype = participant.stereotype || (participant.kind === 'actor' ? 'actor' : '');
  return [...(stereotype ? [{ text: `«${stereotype}»`, size: TEXT_SIZE }] : []), ...splitLines(participant.name).map((text) => ({ text, size: NAME_SIZE, bold: true }))];
}

/**
 * 一组文字行的总高度。
 * @param {Array<{ size: number }>} line_list 各行
 * @returns {number} 像素
 */
function linesHeight(line_list) {
  return line_list.reduce((sum, line) => sum + (line.size === NAME_SIZE ? NAME_LINE : TEXT_LINE), 0);
}

/**
 * 给消息编号并拆好文字行；收集横向间距约束与参与者用到的范围。
 * @param {Array} item_list 条目
 * @param {object} context 编号计数、参与者序号表、约束表
 * @returns {void}
 */
function prepareItems(item_list, context) {
  for (const item of item_list) {
    if (item.fragment) {
      for (const branch of item.branches || [item]) prepareItems(branch.messages, context);
      continue;
    }
    if (item.note !== undefined) {
      item.line_list = splitLines(item.note);
      item.text_w = blockWidth(item.line_list, TEXT_SIZE);
      continue;
    }
    context.number += 1;
    const line_list = splitLines(item.text);
    if (context.autonumber) line_list[0] = `${context.number}. ${line_list[0]}`;
    item.line_list = line_list;
    item.text_w = blockWidth(line_list, TEXT_SIZE);
    const from_index = context.index_map.get(item.from);
    const to_index = context.index_map.get(item.to);
    if (from_index === to_index) {
      const need = Math.max(SELF_W, SELF_LABEL_X + item.text_w) + LABEL_MARGIN;
      if (from_index + 1 < context.count) context.addGap(from_index, from_index + 1, need);
      else context.right_need = Math.max(context.right_need, need);
    } else {
      context.addGap(Math.min(from_index, to_index), Math.max(from_index, to_index), Math.max(MSG_MIN_SPAN, item.text_w + LABEL_MARGIN * 2));
    }
  }
}

/**
 * 时序图排版并生成图里的元素。
 * @param {object} definition 已检查过的定义
 * @param {object} issue 问题清单（排版中发现的情况记为需留意）
 * @returns {{ width: number, height: number, body: string }} 图宽、图高与元素
 */
export function renderSequence(definition, issue) {
  const participant_list = definition.participants.map((participant) => {
    const line_list = participantLines(participant);
    const text_w = blockWidth(line_list.filter((line) => line.size === NAME_SIZE).map((line) => line.text), NAME_SIZE, true);
    const stereo_w = blockWidth(line_list.filter((line) => line.size === TEXT_SIZE).map((line) => line.text), TEXT_SIZE);
    const width = Math.max(PART_MIN_W, Math.ceil((Math.max(text_w, stereo_w) + PART_PAD_X * 2) / 2) * 2);
    return { ...participant, line_list, width };
  });
  const count = participant_list.length;
  const box_h = Math.ceil((Math.max(...participant_list.map((item) => linesHeight(item.line_list))) + PART_PAD_Y * 2) / 2) * 2;
  const has_database = participant_list.some((item) => item.kind === 'database');
  const head_h = box_h + (has_database ? CYLINDER_CAP : 0);

  // 横向：收集约束后从左到右扫一遍
  const gap_map = new Map();
  const context = {
    number: 0,
    autonumber: Boolean(definition.autonumber),
    count,
    right_need: 0,
    index_map: new Map(participant_list.map((item, index) => [item.id, index])),
    addGap(low, high, need) {
      const key = `${low},${high}`;
      gap_map.set(key, Math.max(gap_map.get(key) || 0, need));
    },
  };
  for (let index = 0; index + 1 < count; index += 1) {
    context.addGap(index, index + 1, participant_list[index].width / 2 + participant_list[index + 1].width / 2 + PART_GAP);
  }
  prepareItems(definition.messages, context);
  const x_list = [0];
  for (let high = 1; high < count; high += 1) {
    let x = -Infinity;
    for (let low = 0; low < high; low += 1) {
      const need = gap_map.get(`${low},${high}`);
      if (need !== undefined) x = Math.max(x, x_list[low] + need);
    }
    x_list.push(Math.round(x));
  }

  // 纵向：逐条排，片段的左右边界取其内容的范围再向外留白
  const part_list = [];
  const label_list = [];
  let cursor = head_h + 10;
  const bound = { left: -participant_list[0].width / 2, right: x_list[count - 1] + Math.max(participant_list[count - 1].width / 2, context.right_need) };

  /**
   * 排一组条目，返回它们占用的横向范围。
   * @param {Array} item_list 条目
   * @returns {{ left: number, right: number }} 范围
   */
  function layoutItems(item_list) {
    const range = { left: Infinity, right: -Infinity };
    const extend = (left, right) => {
      range.left = Math.min(range.left, left);
      range.right = Math.max(range.right, right);
    };
    for (const item of item_list) {
      if (item.fragment) {
        extend(...layoutFragment(item));
        continue;
      }
      if (item.note !== undefined) {
        const [first, last] = [item.over[0], item.over[item.over.length - 1]].map((id) => x_list[context.index_map.get(id)]);
        const low = Math.min(first, last);
        const high = Math.max(first, last);
        const width = Math.max(high - low + NOTE_OVERHANG * 2, item.text_w + NOTE_PAD_X * 2 + NOTE_FOLD);
        const left = Math.round((low + high) / 2 - width / 2);
        const top = cursor + 6;
        const height = item.line_list.length * TEXT_LINE + NOTE_PAD_Y * 2;
        part_list.push(noteHtml(left, top, Math.round(width), height, item.line_list));
        cursor = top + height + 6;
        extend(left, left + width);
        continue;
      }
      const from_x = x_list[context.index_map.get(item.from)];
      const to_x = x_list[context.index_map.get(item.to)];
      const label_top = cursor + MSG_GAP_TOP;
      const line_y = label_top + item.line_list.length * TEXT_LINE + LABEL_GAP;
      const dashed = item.kind === 'return';
      const head_kind = dashed ? 'open' : 'filled';
      if (from_x === to_x) {
        const head = lineEnd(head_kind, from_x, line_y + SELF_H, 'left');
        part_list.push(polyline([[from_x, line_y], [from_x + SELF_W, line_y], [from_x + SELF_W, line_y + SELF_H], [from_x + head.stop, line_y + SELF_H]], { dashed, edge: `m${part_list.length}` }), head.html);
        label_list.push({ left: from_x + SELF_LABEL_X, top: label_top, width: item.text_w, line_list: item.line_list, align: 'left' });
        cursor = line_y + SELF_H + MSG_GAP_BOTTOM;
        extend(from_x, from_x + Math.max(SELF_W, SELF_LABEL_X + item.text_w));
      } else {
        const direction = to_x > from_x ? 'right' : 'left';
        const head = lineEnd(head_kind, to_x, line_y, direction);
        const stop_x = to_x - Math.sign(to_x - from_x) * head.stop;
        part_list.push(polyline([[from_x, line_y], [stop_x, line_y]], { dashed, edge: `m${part_list.length}` }), head.html);
        const middle = (from_x + to_x) / 2;
        label_list.push({ left: Math.round(middle - item.text_w / 2), top: label_top, width: item.text_w, line_list: item.line_list, align: 'center' });
        cursor = line_y + MSG_GAP_BOTTOM;
        extend(Math.min(from_x, to_x), Math.max(from_x, to_x));
      }
    }
    return range;
  }

  /**
   * 排一个片段：先排内容，再按内容范围画框、标签与分支分隔线。
   * @param {object} fragment 片段
   * @returns {[number, number]} 框的左右边界
   */
  function layoutFragment(fragment) {
    const top = cursor + 6;
    const branch_list = fragment.branches || [{ guard: fragment.guard, messages: fragment.messages }];
    const tab_w = textWidth(fragment.fragment, TEXT_SIZE) + FRAG_TAB_PAD * 2 + FRAG_CUT;
    cursor = top + FRAG_TAB_H + 2;
    const inner = { left: Infinity, right: -Infinity };
    const separator_list = [];
    branch_list.forEach((branch, index) => {
      const guard = `[${branch.guard}]`;
      if (index > 0) {
        const y = cursor + 4;
        separator_list.push({ y, guard });
        cursor = y + 3 + TEXT_LINE + 2;
      }
      const range = layoutItems(branch.messages);
      inner.left = Math.min(inner.left, range.left);
      inner.right = Math.max(inner.right, range.right);
    });
    const bottom = cursor + 8;
    cursor = bottom + 4;
    const left = Math.round(inner.left - FRAG_PAD);
    const first_guard_w = textWidth(`[${branch_list[0].guard}]`, TEXT_SIZE);
    const header_need = tab_w + 8 + first_guard_w + 10;
    const separator_need = Math.max(0, ...separator_list.map((item) => textWidth(item.guard, TEXT_SIZE) + 16));
    const right = Math.round(Math.max(inner.right + FRAG_PAD, left + header_need, left + separator_need));
    // 外框四条边、标签五边形、守卫与分隔线
    const edge = `f${part_list.length}`;
    part_list.push(
      hLine(left - 0.5, right + 0.5, top, { edge }),
      hLine(left - 0.5, right + 0.5, bottom, { edge }),
      vLine(left, top, bottom, { edge }),
      vLine(right, top, bottom, { edge }),
      hLine(left, left + tab_w - FRAG_CUT, top + FRAG_TAB_H, { edge: `${edge}t` }),
      vLine(left + tab_w, top, top + FRAG_TAB_H - FRAG_CUT, { edge: `${edge}t` }),
      slantLine(left + tab_w - FRAG_CUT, top + FRAG_TAB_H, left + tab_w, top + FRAG_TAB_H - FRAG_CUT),
      `<div class="ttl" style="left:${px(left + FRAG_TAB_PAD)};top:${px(top + 1)};width:${px(tab_w - FRAG_TAB_PAD * 2 - FRAG_CUT + 2)};height:${px(TEXT_LINE)}">${textLines([{ text: fragment.fragment }])}</div>`,
    );
    label_list.push({ left: left + tab_w + 8, top: top + 2, width: first_guard_w, line_list: [`[${branch_list[0].guard}]`], align: 'left' });
    for (const separator of separator_list) {
      part_list.push(hLine(left, right, separator.y, { dashed: true, edge: `${edge}s` }));
      label_list.push({ left: left + 8, top: separator.y + 3, width: textWidth(separator.guard, TEXT_SIZE), line_list: [separator.guard], align: 'left' });
    }
    return [left, right];
  }

  const content_range = layoutItems(definition.messages);
  bound.left = Math.min(bound.left, content_range.left);
  bound.right = Math.max(bound.right, content_range.right);
  for (const label of label_list) {
    bound.left = Math.min(bound.left, label.left);
    bound.right = Math.max(bound.right, label.left + label.width);
  }
  const shift = Math.round(PAD - bound.left);
  const width = Math.round(bound.right - bound.left + PAD * 2);
  const height = cursor + LIFELINE_TAIL + PAD * 2;

  // 参与者框与生命线画在最底层，消息、片段、文字盖在上面
  const head_list = participant_list.map((participant, index) => {
    const center = x_list[index];
    const left = center - participant.width / 2;
    const lifeline = vLine(center, head_h, cursor + LIFELINE_TAIL, { dashed: true, cls: 'll' });
    if (participant.kind === 'database') return cylinderHtml(left, 0, participant.width, head_h, participant.line_list) + lifeline;
    return `<div class="node" style="left:${px(left)};top:${px(head_h - box_h)};width:${px(participant.width)};height:${px(box_h)}">${textLines(participant.line_list)}</div>${lifeline}`;
  });
  const label_html = label_list.map((label) => {
    const line_html = textLines(label.line_list.map((text) => ({ text })));
    return `<div class="lbl" style="left:${px(label.left)};top:${px(label.top)};width:${px(label.width)};height:${px(label.line_list.length * TEXT_LINE)};text-align:${label.align}">${line_html}</div>`;
  });
  const body = `<div style="left:${px(shift)};top:${px(PAD)};width:0;height:0">\n${[...head_list, ...part_list, ...label_html].join('\n')}\n</div>`;
  if (width > 1100) issue.warn('', `图宽 ${width} 像素，超过 1100：消息文字换行、减少参与者或拆图`);
  if (width / height > 2.2) issue.warn('', `宽高比 ${(width / height).toFixed(2)}，大于 2.2：减少参与者或拆图`);
  return { width, height, body };
}

/**
 * 注释框：右上角折角。
 * @param {number} left 左
 * @param {number} top 上
 * @param {number} width 宽
 * @param {number} height 高
 * @param {string[]} line_list 文字行
 * @returns {string} HTML 片段
 */
function noteHtml(left, top, width, height, line_list) {
  const right = left + width;
  return [
    `<div class="node note" style="left:${px(left)};top:${px(top)};width:${px(width)};height:${px(height)};padding:0 ${px(NOTE_PAD_X)};align-items:flex-start;text-align:left">${textLines(line_list.map((text) => ({ text })))}</div>`,
    `<div style="left:${px(right - NOTE_FOLD)};top:${px(top)};width:${px(NOTE_FOLD)};height:${px(NOTE_FOLD)};background:#fff"></div>`,
    slantLine(right - NOTE_FOLD, top + 0.5, right - 0.5, top + NOTE_FOLD),
    vLine(right - NOTE_FOLD, top, top + NOTE_FOLD, { cls: 'fold' }),
    hLine(right - NOTE_FOLD, right, top + NOTE_FOLD - 0.5, { cls: 'fold' }),
  ].join('');
}
