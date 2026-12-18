/**
 * 活动图、状态图、概念数据关系图、组件图：检查定义、量节点、交给网格引擎排版，再画成 HTML。
 *
 * 四种图共用一套写法：nodes 写节点与所在的行列（从 1 起），edges 写连线的两端、标签与线型；
 * 组件图另有 groups（分组框，可套一层），活动图另有 lanes（按列分泳道）。
 */
import { checkArray, checkEnum, checkId, checkKeys, checkPositiveInt, checkString, isPlainObject } from './definition-check.mjs';
import { CYLINDER_CAP, HEAD_SIZE, NAME_LINE, NAME_SIZE, TEXT_LINE, TEXT_SIZE, cylinderHtml, escapeHtml, hLine, lineEnd, polyline, px, textLines, vLine } from './html-kit.mjs';
import { layoutGrid } from './grid-engine.mjs';
import { blockWidth, lineCharCount, splitLines, textWidth } from './text-metrics.mjs';

export const GRID_TYPE_LIST = ['activity', 'state', 'class', 'component'];

const SIDE_LIST = ['top', 'right', 'bottom', 'left'];
const OPPOSITE_SIDE = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const LOOP_NEXT_SIDE = { right: 'top', top: 'left', left: 'bottom', bottom: 'right' };
const LOOP_PREV_SIDE = { top: 'right', left: 'top', bottom: 'left', right: 'bottom' };

/** 各种图的节点种类，第一个是缺省值 */
const NODE_KIND_MAP = {
  activity: ['action', 'initial', 'final', 'decision'],
  state: ['state', 'initial', 'final', 'choice'],
  class: ['class'],
  component: ['component', 'actor', 'database', 'external'],
};

/** 各种图的排版参数：通道缺省宽高、标签放哪一段、是否偏向自上而下、关系图两端留白 */
const LAYOUT_OPTION_MAP = {
  activity: { gap_x: 36, gap_y: 30, label_rule: 'first', flow: true },
  state: { gap_x: 60, gap_y: 46, label_rule: 'longest' },
  class: { gap_x: 72, gap_y: 56, label_rule: 'longest', stub_gap: 30 },
  component: { gap_x: 48, gap_y: 40, label_rule: 'longest' },
};

/** 建议上限：一张图的节点数与活动图菱形数 */
const NODE_LIMIT_MAP = { activity: 18, state: 14, class: 12, component: 16 };
const ACTIVITY_DIAMOND_LIMIT = 5;
const MAX_LINE_CHARS = 12;

/** 概念数据关系图的关系：线型与两端符号（菱形在 from 一端，三角与箭头在 to 一端） */
const RELATION_MAP = {
  association: { dashed: false, head_start: null, head_end: null },
  directed: { dashed: false, head_start: null, head_end: 'open' },
  composition: { dashed: false, head_start: 'diamond-filled', head_end: null },
  aggregation: { dashed: false, head_start: 'diamond-hollow', head_end: null },
  generalization: { dashed: false, head_start: null, head_end: 'hollow' },
  dependency: { dashed: true, head_start: null, head_end: 'open' },
};

/**
 * 检查四种网格图的定义。
 * @param {object} definition 定义
 * @param {object} issue 问题清单
 * @returns {void}
 */
export function checkGridFigure(definition, issue) {
  const type = definition.type;
  const top_key_list = ['type', 'title', 'nodes', 'edges', ...(type === 'component' ? ['groups'] : []), ...(type === 'activity' ? ['lanes'] : [])];
  checkKeys(definition, '', top_key_list, issue);
  if (!checkArray(definition, 'nodes', '', issue)) return;
  const edge_list = checkArray(definition, 'edges', '', issue, false) && definition.edges ? definition.edges : [];
  const id_set = new Set();
  const cell_map = new Map();
  definition.nodes.forEach((node, index) => checkNode(type, node, `nodes[${index}]`, id_set, cell_map, issue));
  const node_id_set = new Set(id_set);
  edge_list.forEach((edge, index) => checkEdge(type, edge, `edges[${index}]`, node_id_set, issue));
  if (type === 'component' && definition.groups !== undefined && checkArray(definition, 'groups', '', issue, false)) checkGroups(definition, id_set, issue);
  if (type === 'activity' && definition.lanes !== undefined && checkArray(definition, 'lanes', '', issue, false)) checkLanes(definition, issue);
  if (type === 'activity' && !issue.error_list.length) checkActivityDiamonds(definition, issue);
  const node_count = definition.nodes.length;
  if (node_count > NODE_LIMIT_MAP[type]) issue.warn('nodes', `节点 ${node_count} 个，超过建议的 ${NODE_LIMIT_MAP[type]} 个，宜拆图`);
}

/**
 * 检查活动图菱形（判定/合并节点）结构合理性，拦截冗余合并菱形与 3 个以上菱形连串。
 * 本绘图引擎的活动图不含并发 Fork/Join 栏，多条互斥分支或循环回边直连动作节点或终态均无语义歧义。
 * @param {object} definition 活动图定义
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkActivityDiamonds(definition, issue) {
  const node_map = new Map(definition.nodes.map((node) => [node.id, node]));
  const in_map = new Map(definition.nodes.map((node) => [node.id, []]));
  const out_map = new Map(definition.nodes.map((node) => [node.id, []]));
  for (const edge of definition.edges || []) {
    if (in_map.has(edge.to)) in_map.get(edge.to).push(edge);
    if (out_map.has(edge.from)) out_map.get(edge.from).push(edge);
  }
  const kindOf = (id) => node_map.get(id)?.kind || 'action';
  const isDiamond = (id) => kindOf(id) === 'decision';
  const isPureMerge = (id) => isDiamond(id) && in_map.get(id).length >= 2 && out_map.get(id).length === 1;

  const diamond_list = definition.nodes.filter((node) => node.kind === 'decision');
  for (const node of diamond_list) {
    const id = node.id;
    const in_count = in_map.get(id).length;
    const out_count = out_map.get(id).length;
    if (in_count <= 1 && out_count <= 1) {
      issue.error(`nodes(${id})`, `菱形“${id}”仅有 ${in_count} 入 ${out_count} 出，既非判定也非汇合，请删除或补全分支`);
      continue;
    }
    if (in_count + out_count > 4) {
      issue.warn(`nodes(${id})`, `菱形“${id}”共接 ${in_count + out_count} 条连线（超过四顶点上限），建议改直连动作框或调整汇合结构`);
    }
    if (!isPureMerge(id)) continue;
    const target_id = out_map.get(id)[0].to;
    const target_kind = kindOf(target_id);
    if (isPureMerge(target_id)) {
      issue.error(`nodes(${id})`, `禁止合并菱形级联（“${id}” → “${target_id}”）：请合并为单个汇合点或直接连入目标动作/终态`);
    } else if (target_kind === 'final') {
      issue.error(`nodes(${id})`, `禁止在终态前设置冗余合并菱形（“${id}” → “${target_id}”）：各分支应直接连入终态或分设独立终态`);
    } else if (target_kind === 'action') {
      if (in_count === 2) {
        issue.error(`nodes(${id})`, `2 条分支或循环回边汇入动作“${target_id}”时禁止前置纯合并菱形“${id}”：请直接从不同侧连入动作节点`);
      } else {
        issue.warn(`nodes(${id})`, `纯合并菱形“${id}”向动作“${target_id}”汇入 ${in_count} 条分支：若动作框可直接接入且走线清晰，建议去掉该合并菱形`);
      }
    } else if (isDiamond(target_id)) {
      const combined_edges = (in_count + in_map.get(target_id).length - 1) + (out_count - 1 + out_map.get(target_id).length);
      if (combined_edges <= 4) {
        issue.error(`nodes(${id})`, `合并菱形“${id}”紧接菱形“${target_id}”且合计仅 ${combined_edges} 条边（≤4）：请按 UML 2.5 合二为一为单个复合菱形`);
      } else {
        issue.warn(`nodes(${id})`, `合并菱形“${id}”紧接菱形“${target_id}”（合计 ${combined_edges} 条边）：建议将循环判定前置或归并分支以减少菱形相邻`);
      }
    }
  }

  const reported_chain = new Set();
  for (const edge1 of definition.edges || []) {
    const u = edge1.from;
    const v = edge1.to;
    if (!isDiamond(u) || !isDiamond(v) || u === v) continue;
    for (const edge2 of out_map.get(v) || []) {
      const w = edge2.to;
      if (!isDiamond(w) || w === u || w === v) continue;
      const key = `${u}->${v}->${w}`;
      if (reported_chain.has(key)) continue;
      reported_chain.add(key);
      issue.error('edges', `禁止 3 个及以上菱形连续串连（“${u}” → “${v}” → “${w}”）：请消除中间合并菱形或归并细碎条件分支`);
    }
  }

  if (diamond_list.length > ACTIVITY_DIAMOND_LIMIT) {
    issue.warn('nodes', `活动图含 ${diamond_list.length} 个菱形，超过建议上限 ${ACTIVITY_DIAMOND_LIMIT} 个：请清理冗余汇合菱形或归并过碎前置判定`);
  }
}

/**
 * 检查一个节点。
 * @param {string} type 图的种类
 * @param {object} node 节点
 * @param {string} path 路径
 * @param {Set<string>} id_set 已用标识
 * @param {Map<string, string>} cell_map 已占的格子
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkNode(type, node, path, id_set, cell_map, issue) {
  if (!isPlainObject(node)) return issue.error(path, '应为对象');
  const kind_list = NODE_KIND_MAP[type];
  const kind_ok = checkEnum(node, 'kind', path, kind_list, issue);
  checkId(node, path, id_set, issue);
  const row_ok = checkPositiveInt(node, 'row', path, issue);
  const col_ok = checkPositiveInt(node, 'col', path, issue);
  if (row_ok && col_ok) {
    const cell = `${node.row},${node.col}`;
    if (cell_map.has(cell)) issue.error(path, `第 ${node.row} 行第 ${node.col} 列已有节点“${cell_map.get(cell)}”，一格只放一个节点`);
    else cell_map.set(cell, node.id);
  }
  // 种类写错时其余字段无从核对
  if (!kind_ok) return;
  const kind = node.kind || kind_list[0];
  const text_kind = !['initial', 'final', 'decision', 'choice'].includes(kind);
  const key_list = ['id', 'kind', 'row', 'col'];
  if (text_kind) key_list.push('text');
  if (kind === 'state') key_list.push('activity');
  if (kind === 'class') key_list.push('attributes', 'stereotype');
  if (kind === 'component' || kind === 'external') key_list.push('stereotype');
  checkKeys(node, path, key_list, issue);
  if (text_kind && checkString(node, 'text', path, issue, { required: true })) warnLongLines(node.text, `${path}.text`, issue);
  if (kind === 'state' && checkString(node, 'activity', path, issue)) warnLongLines(node.activity || '', `${path}.activity`, issue);
  if (node.stereotype !== undefined && checkString(node, 'stereotype', path, issue) && /[«»<>]/.test(node.stereotype)) {
    issue.error(`${path}.stereotype`, '只写构造型名称，不写书名号或尖括号，脚本会加 «»');
  }
  if (kind === 'class' && node.attributes !== undefined && checkArray(node, 'attributes', path, issue, false)) {
    node.attributes.forEach((item, index) => {
      if (typeof item !== 'string' || !item.trim()) issue.error(`${path}.attributes[${index}]`, '应为非空字符串，一项一行');
      else if (item.includes('\n')) issue.error(`${path}.attributes[${index}]`, '一项只写一行，不用换行符');
    });
  }
}

/**
 * 检查一条连线。
 * @param {string} type 图的种类
 * @param {object} edge 连线
 * @param {string} path 路径
 * @param {Set<string>} node_id_set 节点标识
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkEdge(type, edge, path, node_id_set, issue) {
  if (!isPlainObject(edge)) return issue.error(path, '应为对象');
  const key_list = ['from', 'to', 'label', 'from_side', 'to_side', 'label_seg'];
  if (type === 'class') key_list.push('rel', 'from_mult', 'to_mult');
  if (type === 'component') key_list.push('line', 'arrow');
  checkKeys(edge, path, key_list, issue);
  for (const key of ['from', 'to']) {
    if (checkString(edge, key, path, issue, { required: true }) && !node_id_set.has(edge[key])) issue.error(`${path}.${key}`, `没有节点“${edge[key]}”`);
  }
  if (checkString(edge, 'label', path, issue)) warnLongLines(edge.label || '', `${path}.label`, issue);
  checkEnum(edge, 'from_side', path, SIDE_LIST, issue);
  checkEnum(edge, 'to_side', path, SIDE_LIST, issue);
  checkPositiveInt(edge, 'label_seg', path, issue, false);
  if (edge.from === edge.to && edge.from_side && edge.to_side && (edge.from_side === edge.to_side || OPPOSITE_SIDE[edge.from_side] === edge.to_side)) {
    issue.error(path, '自连线的 from_side 与 to_side 要是相邻的两侧（如 right 与 top）');
  }
  if (type === 'class') {
    checkEnum(edge, 'rel', path, Object.keys(RELATION_MAP), issue);
    checkString(edge, 'from_mult', path, issue);
    checkString(edge, 'to_mult', path, issue);
  }
  if (type === 'component') {
    checkEnum(edge, 'line', path, ['solid', 'dashed'], issue);
    checkEnum(edge, 'arrow', path, ['end', 'start', 'both', 'none'], issue);
  }
}

/**
 * 检查组件图的分组：成员存在、各归一处、最多套一层；框的范围里不能有非成员节点，分组之间不能交叠。
 * @param {object} definition 定义
 * @param {Set<string>} id_set 节点标识（分组标识也加进来，二者不能重名）
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkGroups(definition, id_set, issue) {
  const node_map = new Map(definition.nodes.map((node) => [node.id, node]));
  const group_map = new Map();
  definition.groups.forEach((group, index) => {
    const path = `groups[${index}]`;
    if (!isPlainObject(group)) return issue.error(path, '应为对象');
    checkKeys(group, path, ['id', 'title', 'stereotype', 'members'], issue);
    if (checkId(group, path, id_set, issue)) group_map.set(group.id, group);
    checkString(group, 'title', path, issue, { required: true });
    if (group.stereotype !== undefined && checkString(group, 'stereotype', path, issue) && /[«»<>]/.test(group.stereotype)) {
      issue.error(`${path}.stereotype`, '只写构造型名称，不写书名号或尖括号，脚本会加 «»');
    }
    checkArray(group, 'members', path, issue);
  });
  if (issue.error_list.length) return;
  const owner_map = new Map();
  for (const [index, group] of definition.groups.entries()) {
    for (const member of group.members) {
      if (!node_map.has(member) && !group_map.has(member)) issue.error(`groups[${index}].members`, `没有节点或分组“${member}”`);
      else if (member === group.id) issue.error(`groups[${index}].members`, '分组不能包含自己');
      else if (owner_map.has(member)) issue.error(`groups[${index}].members`, `“${member}”已属于分组“${owner_map.get(member)}”，一个成员只归一个分组`);
      else owner_map.set(member, group.id);
    }
  }
  if (issue.error_list.length) return;
  const depthOf = (id) => (owner_map.has(id) ? 1 + depthOf(owner_map.get(id)) : 0);
  const range_map = new Map();
  const rangeOf = (id) => {
    if (node_map.has(id)) return { r1: node_map.get(id).row, r2: node_map.get(id).row, c1: node_map.get(id).col, c2: node_map.get(id).col };
    if (!range_map.has(id)) {
      const list = group_map.get(id).members.map(rangeOf);
      range_map.set(id, { r1: Math.min(...list.map((item) => item.r1)), r2: Math.max(...list.map((item) => item.r2)), c1: Math.min(...list.map((item) => item.c1)), c2: Math.max(...list.map((item) => item.c2)) });
    }
    return range_map.get(id);
  };
  const inside = (id, group_id) => owner_map.get(id) === group_id || (owner_map.has(id) && inside(owner_map.get(id), group_id));
  for (const [index, group] of definition.groups.entries()) {
    if (depthOf(group.id) > 1) issue.error(`groups[${index}]`, '分组最多套一层（分组里的分组不能再含分组）');
    const range = rangeOf(group.id);
    for (const node of definition.nodes) {
      if (node.row >= range.r1 && node.row <= range.r2 && node.col >= range.c1 && node.col <= range.c2 && !inside(node.id, group.id)) {
        issue.error(`groups[${index}]`, `框的范围（第 ${range.r1}～${range.r2} 行、第 ${range.c1}～${range.c2} 列）里有不属于它的节点“${node.id}”：把它移出范围，或加进 members`);
      }
    }
    for (const [other_index, other] of definition.groups.entries()) {
      if (other_index <= index || inside(other.id, group.id) || inside(group.id, other.id)) continue;
      const b = rangeOf(other.id);
      if (range.r1 <= b.r2 && b.r1 <= range.r2 && range.c1 <= b.c2 && b.c1 <= range.c2) issue.error(`groups[${index}]`, `与分组“${other.id}”的范围交叠：不相干的分组要放在不重叠的行列里`);
    }
  }
}

/**
 * 检查活动图的泳道：各泳道按顺序占若干列，合起来要盖住全部节点所在的列。
 * @param {object} definition 定义
 * @param {object} issue 问题清单
 * @returns {void}
 */
function checkLanes(definition, issue) {
  let total = 0;
  definition.lanes.forEach((lane, index) => {
    const path = `lanes[${index}]`;
    if (!isPlainObject(lane)) return issue.error(path, '应为对象');
    checkKeys(lane, path, ['name', 'cols'], issue);
    checkString(lane, 'name', path, issue, { required: true });
    if (checkPositiveInt(lane, 'cols', path, issue, false)) total += lane.cols || 1;
  });
  const max_col = Math.max(0, ...definition.nodes.map((node) => node.col).filter(Number.isInteger));
  if (definition.lanes.length && max_col > total) issue.error('lanes', `泳道一共占 ${total} 列，但有节点在第 ${max_col} 列：加大某条泳道的 cols，或把节点移进来`);
}

/**
 * 每行字数超过建议值时提示。
 * @param {string} text 文字
 * @param {string} path 路径
 * @param {object} issue 问题清单
 * @returns {void}
 */
function warnLongLines(text, path, issue) {
  for (const line of splitLines(text)) {
    if (lineCharCount(line) > MAX_LINE_CHARS) issue.warn(path, `“${line}”超过 ${MAX_LINE_CHARS} 个字，用 \\n 按词换行`);
  }
}

/**
 * 文字行的总高度。
 * @param {Array<{ size?: number }>} line_list 各行
 * @returns {number} 像素
 */
function linesHeight(line_list) {
  return line_list.reduce((sum, line) => sum + (line.size === NAME_SIZE ? NAME_LINE : TEXT_LINE), 0);
}

/**
 * 文字行里最宽一行的宽度。
 * @param {Array<{ text: string, size?: number, bold?: boolean }>} line_list 各行
 * @returns {number} 像素
 */
function linesWidth(line_list) {
  return Math.max(0, ...line_list.map((line) => textWidth(line.text, line.size || TEXT_SIZE, line.bold)));
}

/**
 * 取偶数（向上）。
 * @param {number} value 数值
 * @returns {number} 偶数
 */
function even(value) {
  return Math.ceil(value / 2) * 2;
}

/**
 * 量一个节点：形状、尺寸、是否小节点、是否拉伸，以及画它要用的文字行。
 * @param {string} type 图的种类
 * @param {object} node 节点定义
 * @returns {object} 排版用的节点
 */
function measureNode(type, node) {
  const kind = node.kind || NODE_KIND_MAP[type][0];
  const base = { id: node.id, kind, row: node.row - 1, col: node.col - 1 };
  if (kind === 'initial') return { ...base, shape: 'circle', small: true, width: 20, height: 20 };
  if (kind === 'final') return { ...base, shape: 'circle', small: true, width: 24, height: 24 };
  if (kind === 'decision' || kind === 'choice') return { ...base, shape: 'diamond', small: true, width: 36, height: 36 };
  if (kind === 'action') {
    const line_list = splitLines(node.text).map((text) => ({ text, size: NAME_SIZE, bold: true }));
    return { ...base, shape: 'round', line_list, stretch_w: true, width: even(Math.max(100, linesWidth(line_list) + 28)), height: even(Math.max(36, linesHeight(line_list) + 16)) };
  }
  if (kind === 'state') {
    const line_list = splitLines(node.text).map((text) => ({ text, size: NAME_SIZE, bold: true }));
    const activity_list = splitLines(node.activity).map((text) => ({ text, size: TEXT_SIZE }));
    const width = even(Math.max(100, linesWidth([...line_list, ...activity_list]) + 28));
    const height = even(Math.max(36, linesHeight(line_list) + 16) + (activity_list.length ? linesHeight(activity_list) + 9 : 0));
    return { ...base, shape: 'round', line_list, activity_list, stretch_w: true, width, height };
  }
  if (kind === 'class') {
    const head_list = [...(node.stereotype ? [{ text: `«${node.stereotype}»`, size: TEXT_SIZE }] : []), ...splitLines(node.text).map((text) => ({ text, size: NAME_SIZE, bold: true }))];
    const attribute_list = (node.attributes || []).map((text) => ({ text, size: TEXT_SIZE }));
    const width = even(Math.max(120, linesWidth(head_list) + 28, linesWidth(attribute_list) + 24));
    const height = even(linesHeight(head_list) + 12 + (attribute_list.length ? linesHeight(attribute_list) + 11 : 0));
    return { ...base, shape: 'box', head_list, attribute_list, width, height };
  }
  if (kind === 'database') {
    const line_list = splitLines(node.text).map((text, index) => ({ text, size: NAME_SIZE, bold: index === 0 }));
    return { ...base, shape: 'cylinder', cap: CYLINDER_CAP, line_list, width: even(Math.max(100, linesWidth(line_list) + 28)), height: even(linesHeight(line_list) + CYLINDER_CAP + 20) };
  }
  const stereotype = kind === 'actor' ? 'actor' : node.stereotype || (kind === 'external' ? 'system' : '');
  const line_list = [
    ...(stereotype ? [{ text: `«${stereotype}»`, size: TEXT_SIZE }] : []),
    ...splitLines(node.text).map((text, index) => (index === 0 ? { text, size: NAME_SIZE, bold: true } : { text, size: TEXT_SIZE })),
  ];
  return { ...base, shape: 'box', line_list, stretch_w: true, stretch_h: true, width: even(Math.max(120, linesWidth(line_list) + 28)), height: even(Math.max(44, linesHeight(line_list) + 16)) };
}

/**
 * 文字块的尺寸（标签、多重性）。
 * @param {string|undefined} text 文字
 * @returns {{ width: number, height: number, line_list: string[] }|null} 尺寸与各行；没有文字时为 null
 */
function textSize(text) {
  const line_list = splitLines(text);
  if (!line_list.length) return null;
  return { width: blockWidth(line_list, TEXT_SIZE) + 2, height: line_list.length * TEXT_LINE, line_list };
}

/**
 * 连线的线型与两端符号。
 * @param {string} type 图的种类
 * @param {object} edge 连线定义
 * @returns {{ dashed: boolean, head_start: string|null, head_end: string|null }} 样式
 */
function edgeStyle(type, edge) {
  if (type === 'class') return RELATION_MAP[edge.rel || 'association'];
  if (type === 'component') {
    const dashed = edge.line === 'dashed';
    const head = dashed ? 'open' : 'filled';
    const arrow = edge.arrow || 'end';
    return { dashed, head_start: arrow === 'start' || arrow === 'both' ? head : null, head_end: arrow === 'end' || arrow === 'both' ? head : null };
  }
  return { dashed: false, head_start: null, head_end: 'filled' };
}

/**
 * 把定义整理成排版引擎的输入。
 * @param {object} definition 已检查过的定义
 * @returns {object} 排版输入
 */
function buildModel(definition) {
  const type = definition.type;
  const node_list = definition.nodes.map((node) => measureNode(type, node));
  const edge_list = (definition.edges || []).map((edge, index) => {
    const style = edgeStyle(type, edge);
    let from_side = edge.from_side;
    let to_side = edge.to_side;
    if (edge.from === edge.to) {
      if (!from_side && !to_side) [from_side, to_side] = ['right', 'top'];
      else if (!to_side) to_side = LOOP_NEXT_SIDE[from_side];
      else if (!from_side) from_side = LOOP_PREV_SIDE[to_side];
    }
    return {
      id: `e${index}`,
      index,
      from: edge.from,
      to: edge.to,
      from_side,
      to_side,
      label_seg: edge.label_seg,
      style,
      label: textSize(edge.label),
      from_mult: textSize(edge.from_mult),
      to_mult: textSize(edge.to_mult),
      head_start: style.head_start ? HEAD_SIZE[style.head_start] : null,
      head_end: style.head_end ? HEAD_SIZE[style.head_end] : null,
    };
  });
  const group_list = (definition.groups || []).map((group) => {
    const text = `${group.stereotype ? `«${group.stereotype}» ` : ''}${group.title}`;
    const node_id_set = new Set(definition.nodes.map((node) => node.id));
    return {
      id: group.id,
      kind: 'group',
      text,
      title: { width: textWidth(text, TEXT_SIZE, true) + 2, height: TEXT_LINE },
      node_ids: group.members.filter((id) => node_id_set.has(id)),
      group_ids: group.members.filter((id) => !node_id_set.has(id)),
    };
  });
  let lane_list = null;
  if (definition.lanes && definition.lanes.length) {
    let col = 0;
    lane_list = definition.lanes.map((lane) => {
      const item = { name: { text: lane.name, width: textWidth(lane.name, TEXT_SIZE, true) + 2, height: TEXT_LINE }, c1: col, c2: col + (lane.cols || 1) - 1 };
      col += lane.cols || 1;
      return item;
    });
    group_list.push({ id: '__pool', kind: 'pool', title: { width: 0, height: TEXT_LINE }, node_ids: [], group_ids: [] });
  }
  return { node_list, edge_list, group_list, lane_list };
}

/**
 * 网格图排版并生成图里的元素。
 * @param {object} definition 已检查过的定义
 * @param {object} issue 问题清单（排版中发现的情况记为需留意）
 * @returns {{ width: number, height: number, body: string }} 图宽、图高与元素
 */
export function renderGridFigure(definition, issue) {
  const model = buildModel(definition);
  const layout = layoutGrid(model, LAYOUT_OPTION_MAP[definition.type]);
  const part_list = [];
  // 分组框与泳道在最底层
  for (const frame of layout.group_frame.values()) {
    const owner = `g-${frame.group.id}`;
    part_list.push(
      hLine(frame.left - 0.5, frame.right + 0.5, frame.top, { edge: owner }),
      hLine(frame.left - 0.5, frame.right + 0.5, frame.bottom, { edge: owner }),
      vLine(frame.left, frame.top, frame.bottom, { edge: owner }),
      vLine(frame.right, frame.top, frame.bottom, { edge: owner }),
    );
    if (frame.group.kind === 'pool') {
      part_list.push(hLine(frame.left, frame.right, frame.band_bottom, { edge: 'lane-head' }));
      for (const x of layout.separator_list) part_list.push(vLine(x, frame.top, frame.bottom, { edge: `lane-${x}` }));
    } else {
      const box = layout.title_box.get(frame.group.id);
      part_list.push(`<div class="ttl" style="left:${px(box.x)};top:${px(box.y)};width:${px(box.w)};height:${px(box.h)}">${textLines([{ text: frame.group.text, bold: true }])}</div>`);
    }
  }
  model.lane_list?.forEach((lane, index) => {
    const box = layout.lane_box[index];
    part_list.push(`<div class="ttl" style="left:${px(box.x)};top:${px(box.y)};width:${px(box.w)};height:${px(box.h)};text-align:center">${textLines([{ text: lane.name.text, bold: true }])}</div>`);
  });
  for (const box of layout.node_box.values()) part_list.push(nodeHtml(box));
  for (const edge of model.edge_list) {
    const point_list = layout.edge_point.get(edge.id).map((point) => [...point]);
    if (edge.label_seg && edge.label_seg > point_list.length - 1) issue.warn(`edges[${edge.index}].label_seg`, `路线只有 ${point_list.length - 1} 段，标签放在了最后一段`);
    const head_html = [];
    for (const [kind, at_start] of [[edge.style.head_start, true], [edge.style.head_end, false]]) {
      if (!kind) continue;
      const tip_index = at_start ? 0 : point_list.length - 1;
      const near = point_list[at_start ? 1 : point_list.length - 2];
      const tip = point_list[tip_index];
      const direction = tip[0] > near[0] ? 'right' : tip[0] < near[0] ? 'left' : tip[1] > near[1] ? 'down' : 'up';
      const head = lineEnd(kind, tip[0], tip[1], direction);
      head_html.push(head.html);
      // 线停在符号的底边，箭头尖贴着节点
      if (tip[0] === near[0]) tip[1] -= Math.sign(tip[1] - near[1]) * head.stop;
      else tip[0] -= Math.sign(tip[0] - near[0]) * head.stop;
    }
    part_list.push(polyline(point_list, { dashed: edge.style.dashed, edge: edge.id }), ...head_html);
    for (const [size, box] of [
      [edge.label, layout.label_box.get(edge.id)],
      [edge.from_mult, layout.mult_box.get(`${edge.id}:from_mult`)],
      [edge.to_mult, layout.mult_box.get(`${edge.id}:to_mult`)],
    ]) {
      if (!size) continue;
      part_list.push(`<div class="lbl" style="left:${px(box.x)};top:${px(box.y)};width:${px(box.w)};height:${px(box.h)};text-align:center">${textLines(size.line_list.map((text) => ({ text })))}</div>`);
    }
  }
  for (const failure of layout.failure_list) {
    if (failure.kind === 'title') issue.warn('', `分组“${failure.frame.group.id}”的标题放不下，压住了连线：调整进出这个分组的连线，或给它们加 to_side`);
    else {
      const edge = failure.route.edge;
      const what = failure.kind === 'label' ? '标签' : '多重性';
      issue.warn(`edges[${edge.index}]`, `${edge.from} → ${edge.to} 的${what}放不下，压住了别的元素：用 label_seg 换一段、加 from_side/to_side 改走线，或拉开节点`);
    }
  }
  // 兜底：放不下而越界的文字也要留在图里
  const box_list = [...layout.label_box.values(), ...layout.mult_box.values(), ...layout.title_box.values()];
  const min_x = Math.min(0, ...box_list.map((box) => box.x - 4));
  const min_y = Math.min(0, ...box_list.map((box) => box.y - 4));
  const width = Math.max(layout.width, ...box_list.map((box) => box.x + box.w + 4)) - min_x;
  const height = Math.max(layout.height, ...box_list.map((box) => box.y + box.h + 4)) - min_y;
  if (width > 1100) issue.warn('', `图宽 ${width} 像素，超过 1100：减少列数、文字换行或拆图`);
  if (width / height > 2.2) issue.warn('', `宽高比 ${(width / height).toFixed(2)}，大于 2.2：改成竖向排列或拆图`);
  const body = min_x || min_y ? `<div style="left:${px(-min_x)};top:${px(-min_y)};width:0;height:0">\n${part_list.join('\n')}\n</div>` : part_list.join('\n');
  return { width, height, body };
}

/**
 * 画一个节点。
 * @param {object} box 节点框（含节点信息）
 * @returns {string} HTML 片段
 */
function nodeHtml(box) {
  const node = box.node;
  const position = `left:${px(box.x)};top:${px(box.y)};width:${px(box.w)};height:${px(box.h)}`;
  const data = ` data-id="${escapeHtml(node.id)}"`;
  if (node.kind === 'initial') return `<div class="node dot"${data} style="${position}"></div>`;
  if (node.kind === 'final') return `<div class="node"${data} style="${position};border-radius:50%"><div class="dot" style="width:12px;height:12px"></div></div>`;
  if (node.shape === 'diamond') {
    const side = Math.round((box.w / Math.SQRT2) * 100) / 100;
    return `<div class="node"${data} style="${position};border:none;background:transparent"><div style="width:${px(side)};height:${px(side)};border:1px solid #000;background:#fff;transform:rotate(45deg)"></div></div>`;
  }
  if (node.shape === 'cylinder') return cylinderHtml(box.x, box.y, box.w, box.h, node.line_list).replace('class="node cyl"', `class="node cyl"${data}`);
  if (node.kind === 'class') {
    const head = `<div style="padding:5px 12px">${textLines(node.head_list)}</div>`;
    const body = node.attribute_list.length ? `<div style="align-self:stretch;border-top:1px solid #000;padding:4px 10px;text-align:left;flex:1">${textLines(node.attribute_list)}</div>` : '';
    return `<div class="node"${data} style="${position};justify-content:flex-start">${head}${body}</div>`;
  }
  if (node.kind === 'state' && node.activity_list.length) {
    const head = `<div style="padding:7px 12px 6px">${textLines(node.line_list)}</div>`;
    const body = `<div style="align-self:stretch;border-top:1px solid #000;padding:3px 10px 4px;flex:1;display:flex;flex-direction:column;justify-content:center">${textLines(node.activity_list)}</div>`;
    return `<div class="node round"${data} style="${position};justify-content:flex-start">${head}${body}</div>`;
  }
  return `<div class="node${node.shape === 'round' ? ' round' : ''}"${data} style="${position}">${textLines(node.line_list)}</div>`;
}
