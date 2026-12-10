/**
 * 网格节点加正交连线的排版引擎：活动图、状态图、概念数据关系图、组件图共用。
 *
 * 做法分四步：
 * 1. 抽象网格寻路。第 c 列的中线记为 x=2c+1，第 c 列左侧的通道记为 x=2c（行同理）。连线在这些线的交点之间
 *    走正交折线，不能进入别的节点所在的格子；代价是估算的长度加拐弯、交叉、共用通道、穿越分组边框的罚分。
 * 2. 分道。同一条线（通道或节点中线）上、范围重叠的线段分到不同的道上；道的先后按少交叉排。
 *    通道被分组边框隔成几个区：分组内部的连线走框内，其余走框外。节点中线上的道就是节点边上的连接点。
 * 3. 定尺寸。列宽、行高取节点大小；通道宽取其中各区的道数、分组留白与标签所需；由此得到全部像素坐标。
 * 4. 放文字。连线标签放在所在线段旁边，避开节点、别的线与别的文字；放不下时加宽相关的通道再排，最多几轮。
 */

const TRACK_GAP = 12;
const PORT_GAP = 20;
const PORT_MARGIN = 10;
const GROUP_PAD = 14;
const GROUP_NEST_GAP = 12;
const GROUP_SIDE_GAP = 26;
const FIGURE_PAD = 10;
const EMPTY_COL_W = 60;
const EMPTY_ROW_H = 36;
const BEND_COST = 70;
const CROSS_COST = 70;
const TURN_NEAR_COST = 20;
const SHARE_COST = 22;
const GROUP_CROSS_COST = 220;
const TITLE_CROSS_COST = 160;
const SMALL_SIDE_REUSE_COST = 400;
const SIDE_REUSE_COST = 30;
const FLOW_SIDE_COST = 100;
const LABEL_GAP = 4;
const LABEL_SPACING = 8;
const SELF_LOOP_INSET_X = 18;
const SELF_LOOP_INSET_Y = 9;
const MAX_ROUND = 6;
const MAX_ATTEMPT = 3;
const BRUTE_FORCE_LIMIT = 7;

const DX = [1, 0, -1, 0];
const DY = [0, 1, 0, -1];
const SIDE_OF_EXIT = ['right', 'bottom', 'left', 'top'];
const SIDE_OF_ENTRY = ['left', 'top', 'right', 'bottom'];
const SIDE_LIST = ['top', 'right', 'bottom', 'left'];

/**
 * 最小堆，按代价取出待扩展的状态。
 */
class MinHeap {
  /**
   * 建一个空堆。
   */
  constructor() {
    this.item_list = [];
  }

  /**
   * 放入一项。
   * @param {number} priority 代价
   * @param {*} value 状态
   * @returns {void}
   */
  push(priority, value) {
    const list = this.item_list;
    list.push([priority, value]);
    let index = list.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (list[parent][0] <= list[index][0]) break;
      [list[parent], list[index]] = [list[index], list[parent]];
      index = parent;
    }
  }

  /**
   * 取出代价最小的一项。
   * @returns {[number, *]|undefined} 代价与状态
   */
  pop() {
    const list = this.item_list;
    if (!list.length) return undefined;
    const top = list[0];
    const last = list.pop();
    if (list.length) {
      list[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (left < list.length && list[left][0] < list[smallest][0]) smallest = left;
        if (right < list.length && list[right][0] < list[smallest][0]) smallest = right;
        if (smallest === index) break;
        [list[smallest], list[index]] = [list[index], list[smallest]];
        index = smallest;
      }
    }
    return top;
  }
}

/**
 * 网格排版入口。
 * @param {object} model 节点、连线、分组、泳道（尺寸已量好，行列从 0 起）
 * @param {object} option 各种图的参数：gap_x、gap_y、label_rule、flow、stub_gap
 * @returns {object} 像素排版结果：图宽高、节点框、连线折点、标签位置、分组框、泳道
 */
export function layoutGrid(model, option) {
  const grid = buildGrid(model);
  const estimate = estimateCoords(grid, option);
  // 分组标题大致的右端（估算坐标），寻路时避开
  for (const group of grid.group_map.values()) group.title_right = estimate.x[2 * group.c1] + group.title.width + 30;
  const route_list = routeEdges(grid, estimate, option);
  const segment_list = route_list.flatMap((route) => route.segment_list);
  buildGutterParts(grid, option);
  assignTracks(grid, segment_list);
  for (const route of route_list) chooseLabelSegment(grid, route, estimate, option);
  const tuning = { extra: new Map(), gutter_min: new Map(), region_min: new Map(), attempt: new Map() };
  // 最上方横通道里的标签要放在线的上方、最右侧竖通道里的标签要放在线的右侧，都在图边上，先留出位置
  for (const route of route_list) {
    const segment = route.segment_list[route.label_index];
    const size = route.edge.label;
    if (!size || !segment.gutter) continue;
    if (segment.axis === 'h' && segment.line === 0) tuning.extra.set(segment.uid, size.height + LABEL_GAP);
    if (segment.axis === 'v' && segment.line === 2 * grid.cols) tuning.extra.set(segment.uid, size.width + LABEL_GAP);
  }
  let geometry;
  let placement;
  for (let round = 0; round < MAX_ROUND; round += 1) {
    geometry = computeGeometry(grid, segment_list, tuning, option);
    placement = placeTexts(grid, geometry, route_list, option);
    if (!placement.failure_list.length || !enlargeForFailures(placement.failure_list, geometry, tuning)) break;
  }
  return { ...geometry, ...placement };
}

/**
 * 整理网格：格子占用、分组范围与层级、每个节点所在的分组链。
 * @param {object} model 排版输入
 * @returns {object} 网格
 */
function buildGrid(model) {
  const node_map = new Map(model.node_list.map((node) => [node.id, node]));
  const rows = Math.max(...model.node_list.map((node) => node.row)) + 1;
  const cols = Math.max(...model.node_list.map((node) => node.col), ...(model.lane_list || []).map((lane) => lane.c2)) + 1;
  const cell_map = new Map(model.node_list.map((node) => [`${2 * node.col + 1},${2 * node.row + 1}`, node]));
  const group_map = new Map(model.group_list.map((group) => [group.id, { ...group }]));
  const parent_map = new Map();
  for (const group of group_map.values()) for (const child_id of group.group_ids || []) parent_map.set(child_id, group.id);

  /**
   * 求分组覆盖的行列范围（含子分组）。
   * @param {object} group 分组
   * @returns {object} 范围
   */
  function rangeOf(group) {
    if (group.r1 !== undefined) return group;
    const cell_list = [
      ...(group.node_ids || []).map((id) => node_map.get(id)).map((node) => ({ r1: node.row, r2: node.row, c1: node.col, c2: node.col })),
      ...(group.group_ids || []).map((id) => rangeOf(group_map.get(id))),
    ];
    if (group.kind === 'pool') cell_list.push({ r1: 0, r2: rows - 1, c1: 0, c2: cols - 1 });
    group.r1 = Math.min(...cell_list.map((cell) => cell.r1));
    group.r2 = Math.max(...cell_list.map((cell) => cell.r2));
    group.c1 = Math.min(...cell_list.map((cell) => cell.c1));
    group.c2 = Math.max(...cell_list.map((cell) => cell.c2));
    return group;
  }
  for (const group of group_map.values()) {
    rangeOf(group);
    let depth = 0;
    for (let id = parent_map.get(group.id); id; id = parent_map.get(id)) depth += 1;
    group.depth = depth;
    group.parent = parent_map.get(group.id) || null;
  }
  // 节点所在的分组链：由内向外
  const chain_map = new Map();
  for (const node of model.node_list) {
    const chain = [];
    const group_list = [...group_map.values()];
    const owner = group_list.find((group) => (group.node_ids || []).includes(node.id)) || group_list.find((group) => group.kind === 'pool');
    for (let group = owner; group; group = group.parent ? group_map.get(group.parent) : null) chain.push(group);
    chain_map.set(node.id, chain);
  }
  return { model, node_map, rows, cols, cell_map, group_map, chain_map, lane_list: model.lane_list || null };
}

/**
 * 估算抽象坐标对应的像素位置，供寻路计算长度。
 * @param {object} grid 网格
 * @param {object} option 参数
 * @returns {{ x: number[], y: number[] }} 各抽象坐标的估算像素
 */
function estimateCoords(grid, option) {
  const col_w = Array.from({ length: grid.cols }, (_, col) => Math.max(EMPTY_COL_W, ...grid.model.node_list.filter((node) => node.col === col).map((node) => node.width)));
  const row_h = Array.from({ length: grid.rows }, (_, row) => Math.max(EMPTY_ROW_H, ...grid.model.node_list.filter((node) => node.row === row).map((node) => node.height)));
  const build = (size_list, gap) => {
    const list = [];
    let cursor = 0;
    size_list.forEach((size) => {
      list.push(cursor + gap / 2);
      cursor += gap;
      list.push(cursor + size / 2);
      cursor += size;
    });
    list.push(cursor + gap / 2);
    return list;
  };
  return { x: build(col_w, option.gap_x), y: build(row_h, option.gap_y) };
}

/**
 * 依次为每条连线寻路：先排自连线，再按两端距离由近到远。
 * @param {object} grid 网格
 * @param {object} estimate 估算坐标
 * @param {object} option 参数
 * @returns {object[]} 每条连线的路线（抽象折点与线段）
 */
function routeEdges(grid, estimate, option) {
  const usage = { move: new Map(), pass_h: new Map(), pass_v: new Map(), turn: new Map(), side: new Map() };
  const order_list = grid.model.edge_list
    .map((edge, index) => {
      const source = grid.node_map.get(edge.from);
      const target = grid.node_map.get(edge.to);
      const distance = edge.from === edge.to ? -1 : Math.abs(source.row - target.row) + Math.abs(source.col - target.col);
      return { edge, index, distance };
    })
    .sort((a, b) => a.distance - b.distance || a.index - b.index);
  const route_list = new Array(grid.model.edge_list.length);
  for (const { edge, index } of order_list) {
    const point_list = edge.from === edge.to ? selfLoopPath(grid, edge) : findPath(grid, edge, estimate, usage, option);
    recordUsage(usage, point_list, edge);
    route_list[index] = { edge, index, point_list: compressPath(point_list) };
  }
  for (const route of route_list) route.segment_list = buildSegments(route);
  return route_list;
}

/**
 * 自连线的路线：从一侧出、绕过相邻的角、从另一侧回到自己。
 * @param {object} grid 网格
 * @param {object} edge 连线
 * @returns {Array<[number, number]>} 抽象折点
 */
function selfLoopPath(grid, edge) {
  const node = grid.node_map.get(edge.from);
  const center = [2 * node.col + 1, 2 * node.row + 1];
  const step = { right: [1, 0], left: [-1, 0], top: [0, -1], bottom: [0, 1] };
  const out_side = edge.from_side;
  const in_side = edge.to_side;
  const out_point = [center[0] + step[out_side][0], center[1] + step[out_side][1]];
  const in_point = [center[0] + step[in_side][0], center[1] + step[in_side][1]];
  const horizontal_out = out_side === 'left' || out_side === 'right';
  const corner = horizontal_out ? [out_point[0], in_point[1]] : [in_point[0], out_point[1]];
  return [center, out_point, corner, in_point, center];
}

/**
 * 在抽象网格上找一条代价最小的正交路线（带方向的 Dijkstra）。
 * @param {object} grid 网格
 * @param {object} edge 连线
 * @param {object} estimate 估算坐标
 * @param {object} usage 已排连线的占用
 * @param {object} option 参数
 * @returns {Array<[number, number]>} 抽象折点（逐格）
 */
function findPath(grid, edge, estimate, usage, option) {
  const source = grid.node_map.get(edge.from);
  const target = grid.node_map.get(edge.to);
  const [sx, sy] = [2 * source.col + 1, 2 * source.row + 1];
  const [tx, ty] = [2 * target.col + 1, 2 * target.row + 1];
  const box = edgeBox(grid, edge);
  const crossable_list = crossableGroups(grid, edge);
  const width = 2 * grid.cols + 1;
  const keyOf = (x, y, dir) => (y * width + x) * 5 + dir;
  const exit_list = edge.from_side ? [edge.from_side] : SIDE_LIST;
  const entry_list = edge.to_side ? [edge.to_side] : SIDE_LIST;
  const dist_map = new Map();
  const prev_map = new Map();
  const heap = new MinHeap();
  const start_key = keyOf(sx, sy, 4);
  dist_map.set(start_key, 0);
  heap.push(0, start_key);
  let found_key = null;
  while (true) {
    const top = heap.pop();
    if (!top) break;
    const [cost, key] = top;
    if (cost > dist_map.get(key)) continue;
    const dir = key % 5;
    const cell = (key - dir) / 5;
    const x = cell % width;
    const y = (cell - x) / width;
    if (x === tx && y === ty && dir !== 4) {
      found_key = key;
      break;
    }
    for (let next_dir = 0; next_dir < 4; next_dir += 1) {
      if (dir !== 4 && next_dir === (dir + 2) % 4) continue;
      if (dir === 4 && !exit_list.includes(SIDE_OF_EXIT[next_dir])) continue;
      const nx = x + DX[next_dir];
      const ny = y + DY[next_dir];
      if (nx < box.x1 || nx > box.x2 || ny < box.y1 || ny > box.y2) continue;
      const entering = nx === tx && ny === ty;
      if (entering && !entry_list.includes(SIDE_OF_ENTRY[next_dir])) continue;
      if (!entering && grid.cell_map.has(`${nx},${ny}`)) continue;
      let step = Math.abs(estimate.x[nx] - estimate.x[x]) + Math.abs(estimate.y[ny] - estimate.y[y]);
      if (dir !== 4 && next_dir !== dir) step += BEND_COST;
      if (dir !== 4 && next_dir === dir) {
        // 直穿一个已有连线直穿或拐弯的点，多半会交叉
        const across = next_dir % 2 === 0 ? usage.pass_v.get(`${x},${y}`) || 0 : usage.pass_h.get(`${x},${y}`) || 0;
        step += across * CROSS_COST + (usage.turn.get(`${x},${y}`) || 0) * TURN_NEAR_COST;
      }
      step += (usage.move.get(moveKey(x, y, nx, ny)) || 0) * SHARE_COST;
      for (const group of crossable_list) {
        if (insideGroup(group, x, y) === insideGroup(group, nx, ny)) continue;
        step += GROUP_CROSS_COST;
        // 从上边进出分组时穿过标题所在的一段，另加罚分，让线尽量从标题右边或从侧面进出
        if (nx === x && Math.min(y, ny) === 2 * group.r1 && estimate.x[x] < group.title_right) step += TITLE_CROSS_COST;
      }
      if (dir === 4) step += sideCost(usage, source, SIDE_OF_EXIT[next_dir], option.flow && SIDE_OF_EXIT[next_dir] !== 'bottom');
      if (entering) step += sideCost(usage, target, SIDE_OF_ENTRY[next_dir], option.flow && SIDE_OF_ENTRY[next_dir] !== 'top');
      const next_key = keyOf(nx, ny, next_dir);
      const next_cost = cost + step;
      if (next_cost < (dist_map.get(next_key) ?? Infinity)) {
        dist_map.set(next_key, next_cost);
        prev_map.set(next_key, key);
        heap.push(next_cost, next_key);
      }
    }
  }
  if (found_key === null) throw new Error(`连线 ${edge.from} → ${edge.to} 找不到路线（检查 from_side、to_side 是否把路堵死）`);
  const point_list = [];
  for (let key = found_key; key !== undefined; key = prev_map.get(key)) {
    const cell = Math.floor(key / 5);
    point_list.push([cell % width, Math.floor(cell / width)]);
  }
  return point_list.reverse();
}

/**
 * 节点某一侧已有连线时再用这一侧的罚分；小节点（菱形、圆点）一侧只宜接一条线。
 * @param {object} usage 占用
 * @param {object} node 节点
 * @param {string} side 侧
 * @param {boolean} against_flow 是否违背流向（活动图自上而下）
 * @returns {number} 罚分
 */
function sideCost(usage, node, side, against_flow) {
  const count = usage.side.get(`${node.id}:${side}`) || 0;
  return count * (node.small ? SMALL_SIDE_REUSE_COST : SIDE_REUSE_COST) + (against_flow ? FLOW_SIDE_COST : 0);
}

/**
 * 一步移动的无向键。
 * @param {number} x1 起点 x
 * @param {number} y1 起点 y
 * @param {number} x2 终点 x
 * @param {number} y2 终点 y
 * @returns {string} 键
 */
function moveKey(x1, y1, x2, y2) {
  return x1 < x2 || (x1 === x2 && y1 < y2) ? `${x1},${y1},${x2},${y2}` : `${x2},${y2},${x1},${y1}`;
}

/**
 * 点是否严格在分组框内（框所在的通道线不算内）。
 * @param {object} group 分组
 * @param {number} x 抽象 x
 * @param {number} y 抽象 y
 * @returns {boolean} 是否在内
 */
function insideGroup(group, x, y) {
  return x > 2 * group.c1 && x < 2 * group.c2 + 2 && y > 2 * group.r1 && y < 2 * group.r2 + 2;
}

/**
 * 两端共同所在的最内层分组；没有时为 null。
 * @param {object} grid 网格
 * @param {object} edge 连线
 * @returns {object|null} 分组
 */
function commonGroup(grid, edge) {
  const target_chain = grid.chain_map.get(edge.to);
  return grid.chain_map.get(edge.from).find((group) => target_chain.includes(group)) || null;
}

/**
 * 连线可走的范围：两端同在一个分组里时不出这个分组，否则是整张图。
 * @param {object} grid 网格
 * @param {object} edge 连线
 * @returns {{ x1: number, x2: number, y1: number, y2: number }} 抽象坐标范围
 */
function edgeBox(grid, edge) {
  const group = commonGroup(grid, edge);
  if (!group) return { x1: 0, x2: 2 * grid.cols, y1: 0, y2: 2 * grid.rows };
  return { x1: 2 * group.c1, x2: 2 * group.c2 + 2, y1: 2 * group.r1, y2: 2 * group.r2 + 2 };
}

/**
 * 连线穿越时要罚分的分组：除了两端共同所在的分组及其外层。
 * @param {object} grid 网格
 * @param {object} edge 连线
 * @returns {object[]} 分组
 */
function crossableGroups(grid, edge) {
  const group = commonGroup(grid, edge);
  const keep_list = [];
  for (let item = group; item; item = item.parent ? grid.group_map.get(item.parent) : null) keep_list.push(item);
  return [...grid.group_map.values()].filter((item) => item.kind !== 'pool' && !keep_list.includes(item));
}

/**
 * 记下一条路线占用的移动、直穿点、拐点与节点侧，供后面的连线避让。
 * @param {object} usage 占用
 * @param {Array<[number, number]>} point_list 逐格折点
 * @param {object} edge 连线
 * @returns {void}
 */
function recordUsage(usage, point_list, edge) {
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  for (let index = 0; index + 1 < point_list.length; index += 1) {
    const [x1, y1] = point_list[index];
    const [x2, y2] = point_list[index + 1];
    bump(usage.move, moveKey(x1, y1, x2, y2));
    if (index === 0) continue;
    const [x0, y0] = point_list[index - 1];
    const straight = (x0 === x1 && x1 === x2) || (y0 === y1 && y1 === y2);
    if (!straight) bump(usage.turn, `${x1},${y1}`);
    else bump(y0 === y1 ? usage.pass_h : usage.pass_v, `${x1},${y1}`);
  }
  const first_dir = directionOf(point_list[0], point_list[1]);
  const last_dir = directionOf(point_list[point_list.length - 2], point_list[point_list.length - 1]);
  bump(usage.side, `${edge.from}:${SIDE_OF_EXIT[first_dir]}`);
  bump(usage.side, `${edge.to}:${SIDE_OF_ENTRY[last_dir]}`);
}

/**
 * 两个相邻点之间的方向。
 * @param {[number, number]} from 起点
 * @param {[number, number]} to 终点
 * @returns {number} 0 右、1 下、2 左、3 上
 */
function directionOf(from, to) {
  if (to[0] > from[0]) return 0;
  if (to[1] > from[1]) return 1;
  if (to[0] < from[0]) return 2;
  return 3;
}

/**
 * 把逐格折点压缩成只含起点、拐点、终点。
 * @param {Array<[number, number]>} point_list 逐格折点
 * @returns {Array<[number, number]>} 压缩后的折点
 */
function compressPath(point_list) {
  const result = [point_list[0]];
  for (let index = 1; index + 1 < point_list.length; index += 1) {
    if (directionOf(point_list[index - 1], point_list[index]) !== directionOf(point_list[index], point_list[index + 1])) result.push(point_list[index]);
  }
  result.push(point_list[point_list.length - 1]);
  return result;
}

/**
 * 把路线拆成线段，记下所在的线、范围、两端拐向（供分道排序）。接节点的一端向内缩半格，免得与节点另一侧的线段相连。
 * @param {object} route 路线
 * @returns {object[]} 线段
 */
function buildSegments(route) {
  const point_list = route.point_list;
  const last = point_list.length - 2;
  return point_list.slice(0, -1).map((point, index) => {
    const next = point_list[index + 1];
    const axis = point[0] === next[0] ? 'v' : 'h';
    const along = axis === 'v' ? 1 : 0;
    const across = 1 - along;
    let start = point[along];
    let end = next[along];
    const sign = Math.sign(end - start);
    if (index === 0) start += sign * 0.5;
    if (index === last) end -= sign * 0.5;
    const start_turn = index === 0 ? 0 : Math.sign(point_list[index - 1][across] - point[across]);
    const end_turn = index === last ? 0 : Math.sign(point_list[index + 2][across] - next[across]);
    const forward = start <= end;
    return {
      route,
      index,
      uid: `${route.index}:${index}`,
      axis,
      line: point[across],
      dir: directionOf(point, next),
      lo: forward ? start : end,
      hi: forward ? end : start,
      lo_turn: forward ? start_turn : end_turn,
      hi_turn: forward ? end_turn : start_turn,
      source_end: index === 0 ? route.edge.from : null,
      target_end: index === last ? route.edge.to : null,
    };
  });
}

/**
 * 为每条通道列出由低到高（左到右或上到下）的区、分组边框与标题带。
 * 低侧的分组（框的右边或下边在这条通道）由内向外排，高侧的由外向内排，中间是不属于任何分组的区。
 * @param {object} grid 网格
 * @param {object} option 参数
 * @returns {void}
 */
function buildGutterParts(grid, option) {
  grid.parts = { v: [], h: [] };
  for (const axis of ['v', 'h']) {
    const count = axis === 'v' ? grid.cols : grid.rows;
    for (let gutter = 0; gutter <= count; gutter += 1) {
      const group_list = [...grid.group_map.values()];
      const low_list = group_list.filter((group) => (axis === 'v' ? group.c2 + 1 : group.r2 + 1) === gutter);
      const high_list = group_list.filter((group) => (axis === 'v' ? group.c1 : group.r1) === gutter);
      const low_depth_list = [...new Set(low_list.map((group) => group.depth))].sort((a, b) => b - a);
      const high_depth_list = [...new Set(high_list.map((group) => group.depth))].sort((a, b) => a - b);
      const part_list = [];
      const lane_split = axis === 'v' && grid.lane_list && gutter > 0 && gutter < count && grid.lane_list.some((lane) => lane.c1 === gutter);
      low_depth_list.forEach((depth, index) => {
        part_list.push({ kind: 'region', key: `L${depth}`, min: index === 0 ? GROUP_PAD : GROUP_NEST_GAP });
        part_list.push({ kind: 'barrier', key: `L${depth}` });
      });
      const outer = gutter === 0 || gutter === count;
      if (lane_split) {
        const half = Math.round(option.gap_x / 2);
        part_list.push({ kind: 'region', key: 'LL', min: half }, { kind: 'barrier', key: 'S' }, { kind: 'region', key: 'LH', min: half });
      } else {
        // 中间区：图边上的通道不留白；挨着分组边框的留固定间距；两侧都是节点时用这种图的缺省通道宽
        let min = 0;
        if (!outer) min = low_depth_list.length || high_depth_list.length ? GROUP_SIDE_GAP : null;
        part_list.push({ kind: 'region', key: 'M', min, open: min === null });
      }
      high_depth_list.forEach((depth, index) => {
        part_list.push({ kind: 'barrier', key: `H${depth}` });
        if (axis === 'h') {
          const band = Math.max(0, ...high_list.filter((group) => group.depth === depth).map((group) => group.title.height + 8));
          if (band) part_list.push({ kind: 'band', key: `H${depth}`, size: band });
        }
        part_list.push({ kind: 'region', key: `H${depth}`, min: index === high_depth_list.length - 1 ? GROUP_PAD : GROUP_NEST_GAP });
      });
      grid.parts[axis][gutter] = part_list;
    }
  }
}

/**
 * 线段在通道里属于哪个区：两端共同所在、且边框在这条通道里的最内层分组的框内；都不是时走中间区。
 * @param {object} grid 网格
 * @param {object} segment 线段
 * @returns {string} 区的键
 */
function regionOf(grid, segment) {
  const gutter = segment.line / 2;
  const axis = segment.axis;
  const edge = segment.route.edge;
  if (axis === 'v' && grid.parts.v[gutter].some((part) => part.key === 'S')) {
    const laneOf = (id) => grid.lane_list.findIndex((lane) => lane.c1 <= grid.node_map.get(id).col && grid.node_map.get(id).col <= lane.c2);
    const low_lane = grid.lane_list.findIndex((lane) => lane.c2 + 1 === gutter);
    if (laneOf(edge.from) === low_lane && laneOf(edge.to) === low_lane) return 'LL';
    if (laneOf(edge.from) === low_lane + 1 && laneOf(edge.to) === low_lane + 1) return 'LH';
    return grid.node_map.get(edge.from).col < gutter ? 'LL' : 'LH';
  }
  const common = commonGroup(grid, edge);
  for (let group = common; group; group = group.parent ? grid.group_map.get(group.parent) : null) {
    if ((axis === 'v' ? group.c2 + 1 : group.r2 + 1) === gutter) return `L${group.depth}`;
    if ((axis === 'v' ? group.c1 : group.r1) === gutter) return `H${group.depth}`;
  }
  return 'M';
}

/**
 * 分道：按所在的线与区分组，范围相连的线段成簇，簇内按少交叉排序后逐个放到不与前面重叠的最低道上。
 * @param {object} grid 网格
 * @param {object[]} segment_list 全部线段
 * @returns {void}
 */
function assignTracks(grid, segment_list) {
  const bucket_map = new Map();
  for (const segment of segment_list) {
    segment.gutter = segment.line % 2 === 0;
    segment.region = segment.gutter ? regionOf(grid, segment) : 'C';
    const key = `${segment.axis}${segment.line}:${segment.region}`;
    if (!bucket_map.has(key)) bucket_map.set(key, []);
    bucket_map.get(key).push(segment);
  }
  grid.cluster_list = [];
  for (const [key, bucket] of bucket_map) {
    for (const cluster of overlapClusters(bucket)) {
      const ordered = orderCluster(cluster);
      let track_count = 0;
      ordered.forEach((segment, index) => {
        let track = 0;
        for (const earlier of ordered.slice(0, index)) {
          if (segmentsConflict(earlier, segment)) track = Math.max(track, earlier.track + 1);
        }
        segment.track = track;
        track_count = Math.max(track_count, track + 1);
      });
      const record = { key, axis: ordered[0].axis, line: ordered[0].line, region: ordered[0].region, segment_list: ordered, track_count };
      for (const segment of ordered) segment.cluster = record;
      grid.cluster_list.push(record);
    }
  }
}

/**
 * 两条线段是否必须分道：不同连线、范围有重叠或首尾相接。
 * @param {object} a 线段
 * @param {object} b 线段
 * @returns {boolean} 是否冲突
 */
function segmentsConflict(a, b) {
  return a.route !== b.route && a.lo <= b.hi && b.lo <= a.hi;
}

/**
 * 把一组线段按范围相连分成簇。
 * @param {object[]} bucket 同一条线、同一个区的线段
 * @returns {object[][]} 簇
 */
function overlapClusters(bucket) {
  const sorted = [...bucket].sort((a, b) => a.lo - b.lo || a.route.index - b.route.index || a.index - b.index);
  const cluster_list = [];
  for (const segment of sorted) {
    const owner = cluster_list.find((cluster) => cluster.some((item) => segmentsConflict(item, segment)));
    if (!owner) {
      cluster_list.push([segment]);
      continue;
    }
    owner.push(segment);
    // 新线段可能把两个簇连起来
    for (let index = cluster_list.length - 1; index >= 0; index -= 1) {
      const other = cluster_list[index];
      if (other !== owner && other.some((item) => segmentsConflict(item, segment))) {
        owner.push(...other);
        cluster_list.splice(index, 1);
      }
    }
  }
  return cluster_list;
}

/**
 * a 放在 b 的低侧（左或上）时两者之间的交叉数：一端拐向对方、且拐点落在对方范围内，就要穿过对方。
 * @param {object} a 低侧线段
 * @param {object} b 高侧线段
 * @returns {number} 交叉数
 */
function pairCrossing(a, b) {
  if (!segmentsConflict(a, b)) return 0;
  let count = 0;
  const a_end_list = [[a.lo, a.lo_turn], [a.hi, a.hi_turn]];
  const b_end_list = [[b.lo, b.lo_turn], [b.hi, b.hi_turn]];
  for (const [at, turn] of a_end_list) if (turn === 1 && b.lo < at && at < b.hi) count += 1;
  for (const [at, turn] of b_end_list) if (turn === -1 && a.lo < at && at < a.hi) count += 1;
  for (const [a_at, a_turn] of a_end_list) {
    for (const [b_at, b_turn] of b_end_list) if (a_at === b_at && a_turn === 1 && b_turn === -1) count += 1;
  }
  return count;
}

/**
 * 簇内排序，使交叉最少：七条以内穷举，多了用相邻交换逐步改进。
 * @param {object[]} cluster 簇
 * @returns {object[]} 由低到高的顺序
 */
function orderCluster(cluster) {
  const base = [...cluster].sort((a, b) => a.lo_turn + a.hi_turn - (b.lo_turn + b.hi_turn) || a.route.index - b.route.index || a.index - b.index);
  const totalCost = (order) => {
    let sum = 0;
    for (let i = 0; i < order.length; i += 1) for (let j = i + 1; j < order.length; j += 1) sum += pairCrossing(order[i], order[j]);
    return sum;
  };
  if (base.length <= 1) return base;
  if (base.length <= BRUTE_FORCE_LIMIT) {
    let best = base;
    let best_cost = totalCost(base);
    const permute = (prefix, rest) => {
      if (best_cost === 0) return;
      if (!rest.length) {
        const cost = totalCost(prefix);
        if (cost < best_cost) {
          best = prefix;
          best_cost = cost;
        }
        return;
      }
      rest.forEach((item, index) => permute([...prefix, item], [...rest.slice(0, index), ...rest.slice(index + 1)]));
    };
    permute([], base);
    return best;
  }
  const order = [...base];
  for (let improved = true; improved; ) {
    improved = false;
    for (let index = 0; index + 1 < order.length; index += 1) {
      const before = pairCrossing(order[index], order[index + 1]);
      const after = pairCrossing(order[index + 1], order[index]);
      if (after < before) {
        [order[index], order[index + 1]] = [order[index + 1], order[index]];
        improved = true;
      }
    }
  }
  return order;
}

/**
 * 选定连线标签所在的线段：作者指定的优先；自连线放在环外侧的第二段；活动图放在第一段（守卫贴近判断）；
 * 其余取得分最高的一段：按估算长度，跨过分组边框的节点中线段打折（标签容易压框），一样长时取居中的一段。
 * @param {object} grid 网格
 * @param {object} route 路线
 * @param {object} estimate 估算坐标
 * @param {object} option 参数
 * @returns {void}
 */
function chooseLabelSegment(grid, route, estimate, option) {
  const list = route.segment_list;
  const edge = route.edge;
  const scoreOf = (segment) => {
    const coord = segment.axis === 'v' ? estimate.y : estimate.x;
    const length = Math.abs(coord[Math.ceil(segment.hi)] - coord[Math.floor(segment.lo)]);
    if (segment.gutter || list.length === 1) return length;
    const cross_axis = segment.axis === 'v' ? 'h' : 'v';
    let crosses = false;
    for (let at = Math.floor(segment.lo) + 1; at < segment.hi; at += 1) {
      if (at % 2 === 0 && grid.parts[cross_axis][at / 2].some((part) => part.kind === 'barrier')) crosses = true;
    }
    return crosses ? length * 0.4 : length;
  };
  let index;
  if (edge.label_seg) index = Math.min(edge.label_seg, list.length) - 1;
  else if (edge.from === edge.to) index = 1;
  else if (option.label_rule === 'first') index = 0;
  else {
    index = 0;
    list.forEach((segment, item_index) => {
      const better = scoreOf(segment) - scoreOf(list[index]);
      const middle = Math.abs(item_index - (list.length - 1) / 2) < Math.abs(index - (list.length - 1) / 2);
      if (better > 1 || (Math.abs(better) <= 1 && middle)) index = item_index;
    });
  }
  route.label_index = index;
}

/**
 * 由分道结果、标签预留与加宽量算出全部像素坐标。
 * @param {object} grid 网格
 * @param {object[]} segment_list 线段
 * @param {object} tuning 各轮累加的加宽量
 * @param {object} option 参数
 * @returns {object} 像素排版
 */
function computeGeometry(grid, segment_list, tuning, option) {
  const node_list = grid.model.node_list;
  // 节点中线上的道：每簇以节点中心为准对称排开，簇内道距受节点边长限制
  for (const cluster of grid.cluster_list.filter((item) => item.region === 'C')) {
    let gap = PORT_GAP;
    for (const segment of cluster.segment_list) {
      const id = segment.source_end || segment.target_end;
      if (!id || cluster.track_count < 2) continue;
      const node = grid.node_map.get(id);
      if (node.small) continue;
      const side_length = segment.axis === 'v' ? node.width : node.height;
      gap = Math.min(gap, (side_length - PORT_MARGIN * 2) / (cluster.track_count - 1));
    }
    cluster.gap = Math.max(6, Math.floor(gap));
    for (const segment of cluster.segment_list) {
      const id = segment.source_end || segment.target_end;
      const small = id && grid.node_map.get(id).small;
      segment.offset = small ? 0 : Math.round((segment.track - (cluster.track_count - 1) / 2) * cluster.gap);
    }
  }
  const col_w = sizeList(grid.cols, (col) => node_list.filter((node) => node.col === col).map((node) => node.width), EMPTY_COL_W, grid, 'v');
  const row_h = sizeList(grid.rows, (row) => node_list.filter((node) => node.row === row).map((node) => node.height), EMPTY_ROW_H, grid, 'h');
  const v_layout = Array.from({ length: grid.cols + 1 }, (_, gutter) => layoutGutter(grid, 'v', gutter, tuning, option));
  const h_layout = Array.from({ length: grid.rows + 1 }, (_, gutter) => layoutGutter(grid, 'h', gutter, tuning, option));
  const place = (layout_list, size_list) => {
    const gutter_at = [];
    const cell_at = [];
    let cursor = FIGURE_PAD;
    layout_list.forEach((layout, index) => {
      gutter_at.push(cursor);
      cursor += layout.size;
      if (index < size_list.length) {
        cell_at.push(cursor);
        cursor += size_list[index];
      }
    });
    return { gutter_at, cell_at, total: cursor + FIGURE_PAD };
  };
  // 分组框至少要放得下自己的标题：不够时把差额匀给分组所在的各列（列里可拉伸的节点随之变宽）
  for (const group of [...grid.group_map.values()].sort((a, b) => b.depth - a.depth)) {
    if (group.kind === 'pool') continue;
    const left_gutter = v_layout[group.c1];
    let inner = left_gutter.size - left_gutter.part_pos.get(`barrier:H${group.depth}`) + v_layout[group.c2 + 1].part_pos.get(`barrier:L${group.depth}`);
    for (let col = group.c1; col <= group.c2; col += 1) inner += col_w[col] + (col > group.c1 ? v_layout[col].size : 0);
    const deficit = group.title.width + 16 - inner;
    if (deficit <= 0) continue;
    const count = group.c2 - group.c1 + 1;
    for (let col = group.c1; col <= group.c2; col += 1) col_w[col] += Math.ceil(deficit / count / 2) * 2;
  }
  const x_place = place(v_layout, col_w);
  const y_place = place(h_layout, row_h);

  // 节点框：在格子里居中；可拉伸的节点拉满列宽，或拉到同一行可拉伸节点的最大高度
  const stretch_h = Array.from({ length: grid.rows }, (_, row) => Math.max(0, ...node_list.filter((node) => node.row === row && node.stretch_h).map((node) => node.height)));
  const node_box = new Map();
  for (const node of node_list) {
    const width = node.stretch_w ? col_w[node.col] : node.width;
    const height = node.stretch_h ? stretch_h[node.row] : node.height;
    const x = x_place.cell_at[node.col] + (col_w[node.col] - width) / 2;
    const y = y_place.cell_at[node.row] + (row_h[node.row] - height) / 2;
    node_box.set(node.id, { x, y, w: width, h: height, cx: x + width / 2, cy: y + height / 2, node });
  }

  // 自连线：它的连接点已是这一侧朝那个角的最外一个时，再挪到贴近角的位置，环就小而紧凑
  for (const cluster of grid.cluster_list) {
    if (cluster.region !== 'C') continue;
    for (const segment of cluster.segment_list) {
      const edge = segment.route.edge;
      if (edge.from !== edge.to || grid.node_map.get(edge.from).small) continue;
      const toward = segment.index === 0 ? edge.to_side : edge.from_side;
      const sign = toward === 'top' || toward === 'left' ? -1 : 1;
      const outermost = cluster.segment_list.every((other) => other === segment || sign * (other.offset - segment.offset) < 0);
      if (!outermost) continue;
      const box = node_box.get(edge.from);
      const half = segment.axis === 'v' ? box.w / 2 : box.h / 2;
      const magnitude = Math.round(half - (segment.axis === 'v' ? SELF_LOOP_INSET_X : SELF_LOOP_INSET_Y));
      if (magnitude > sign * segment.offset) segment.offset = sign * magnitude;
    }
  }

  // 线段的像素位置
  for (const segment of segment_list) {
    if (segment.gutter) {
      const gutter = segment.line / 2;
      const layout = segment.axis === 'v' ? v_layout[gutter] : h_layout[gutter];
      segment.pos = (segment.axis === 'v' ? x_place.gutter_at[gutter] : y_place.gutter_at[gutter]) + layout.track_pos.get(segment.uid);
    } else {
      const cell = (segment.line - 1) / 2;
      segment.pos = segment.axis === 'v' ? x_place.cell_at[cell] + col_w[cell] / 2 + segment.offset : y_place.cell_at[cell] + row_h[cell] / 2 + segment.offset;
    }
  }

  // 分组框与标题带
  const group_frame = new Map();
  for (const group of grid.group_map.values()) {
    const key_low = `L${group.depth}`;
    const key_high = `H${group.depth}`;
    const left = x_place.gutter_at[group.c1] + v_layout[group.c1].part_pos.get(`barrier:${key_high}`);
    const right = x_place.gutter_at[group.c2 + 1] + v_layout[group.c2 + 1].part_pos.get(`barrier:${key_low}`);
    const top = y_place.gutter_at[group.r1] + h_layout[group.r1].part_pos.get(`barrier:${key_high}`);
    const bottom = y_place.gutter_at[group.r2 + 1] + h_layout[group.r2 + 1].part_pos.get(`barrier:${key_low}`);
    const band = h_layout[group.r1].part_pos.get(`band:${key_high}`);
    const band_size = group.title.height + 8;
    group_frame.set(group.id, { group, left, right, top, bottom, band_top: y_place.gutter_at[group.r1] + band, band_bottom: y_place.gutter_at[group.r1] + band + band_size });
  }
  const separator_list = [];
  if (grid.lane_list) {
    for (let gutter = 1; gutter < grid.cols; gutter += 1) {
      const at = v_layout[gutter].part_pos.get('barrier:S');
      if (at !== undefined) separator_list.push(x_place.gutter_at[gutter] + at);
    }
  }

  // 连线折点
  const edge_point = new Map();
  for (const route of new Set(segment_list.map((segment) => segment.route))) {
    edge_point.set(route.edge.id, routePoints(route, node_box));
  }
  return { width: x_place.total, height: y_place.total, node_box, group_frame, separator_list, edge_point, col_w, row_h, x_place, y_place, v_layout, h_layout, grid_parts: grid.parts, cluster_list: grid.cluster_list };
}

/**
 * 列宽或行高：取该列（行）节点的最大尺寸，空列（行）给一个默认值；节点中线上道多时再加宽；结果取偶数。
 * @param {number} count 列数或行数
 * @param {Function} sizesOf 取某列（行）节点尺寸的函数
 * @param {number} empty 空列（行）的尺寸
 * @param {object} grid 网格
 * @param {string} axis v 表示列、h 表示行
 * @returns {number[]} 尺寸
 */
function sizeList(count, sizesOf, empty, grid, axis) {
  return Array.from({ length: count }, (_, index) => {
    const size_list = sizesOf(index);
    let size = size_list.length ? Math.max(...size_list) : empty;
    for (const cluster of grid.cluster_list) {
      if (cluster.region === 'C' && cluster.axis === axis && cluster.line === 2 * index + 1) size = Math.max(size, (cluster.track_count - 1) * cluster.gap + PORT_GAP * 2);
    }
    return Math.ceil(size / 2) * 2;
  });
}

/**
 * 排一条通道：依次摆区、分组边框、标题带；区里的每簇道居中排开，标签预留加在道旁。
 * 竖通道里标签在线右侧，预留加在道后；横通道里标签在线上方，预留加在道前。
 * @param {object} grid 网格
 * @param {string} axis v 或 h
 * @param {number} gutter 通道序号
 * @param {object} tuning 加宽量
 * @param {object} option 参数
 * @returns {{ size: number, track_pos: Map, part_pos: Map, region_size: Map }} 通道宽、其中各物的相对位置与各区的宽
 */
function layoutGutter(grid, axis, gutter, tuning, option) {
  const part_list = grid.parts[axis][gutter];
  const default_gap = axis === 'v' ? option.gap_x : option.gap_y;
  const track_pos = new Map();
  const part_pos = new Map();
  const region_size = new Map();
  const info_list = part_list.map((part) => {
    if (part.kind !== 'region') return null;
    // 概念数据关系图的中间区两端多留白，给菱形、三角与多重性留位置
    const edge_gap = option.stub_gap && part.key === 'M' ? option.stub_gap : TRACK_GAP;
    const item_list = grid.cluster_list
      .filter((cluster) => cluster.axis === axis && cluster.line === 2 * gutter && cluster.region === part.key)
      .map((cluster) => {
        const extra_list = new Array(cluster.track_count).fill(0);
        for (const segment of cluster.segment_list) extra_list[segment.track] = Math.max(extra_list[segment.track], tuning.extra.get(segment.uid) || 0);
        const content = (cluster.track_count - 1) * TRACK_GAP + edge_gap * 2 + extra_list.reduce((sum, value) => sum + value, 0);
        return { cluster, extra_list, content };
      });
    const min = part.open ? default_gap : part.min;
    const size = Math.max(min, tuning.region_min.get(`${axis}${gutter}:${part.key}`) || 0, ...item_list.map((item) => item.content));
    return { item_list, size, edge_gap };
  });
  const total = part_list.reduce((sum, part, index) => sum + (part.kind === 'region' ? info_list[index].size : part.kind === 'band' ? part.size : 0), 0);
  const wanted = tuning.gutter_min.get(`${axis}${gutter}`) || 0;
  if (wanted > total) {
    const index = part_list.findIndex((part) => part.kind === 'region' && (part.key === 'M' || part.key === 'LL'));
    info_list[index === -1 ? part_list.findIndex((part) => part.kind === 'region') : index].size += wanted - total;
  }
  let cursor = 0;
  part_list.forEach((part, index) => {
    if (part.kind === 'barrier') {
      part_pos.set(`barrier:${part.key}`, Math.round(cursor));
      return;
    }
    if (part.kind === 'band') {
      part_pos.set(`band:${part.key}`, Math.round(cursor));
      cursor += part.size;
      return;
    }
    const info = info_list[index];
    for (const item of info.item_list) {
      let at = cursor + (info.size - item.content) / 2 + info.edge_gap - TRACK_GAP;
      const position_list = item.extra_list.map((extra) => {
        at += TRACK_GAP;
        if (axis === 'h') at += extra;
        const position = Math.round(at);
        if (axis === 'v') at += extra;
        return position;
      });
      for (const segment of item.cluster.segment_list) track_pos.set(segment.uid, position_list[segment.track]);
    }
    region_size.set(part.key, info.size);
    cursor += info.size;
  });
  return { size: Math.round(cursor), track_pos, part_pos, region_size };
}

/**
 * 由线段位置得到连线的像素折点：首尾落在节点边上（菱形、圆、圆柱按实际轮廓），中间是相邻两段的交点。
 * @param {object} route 路线
 * @param {Map} node_box 节点框
 * @returns {Array<[number, number]>} 像素折点
 */
function routePoints(route, node_box) {
  const list = route.segment_list;
  const source = node_box.get(route.edge.from);
  const target = node_box.get(route.edge.to);
  const point_list = [endPoint(source, list[0], true)];
  for (let index = 0; index + 1 < list.length; index += 1) {
    const [a, b] = [list[index], list[index + 1]];
    point_list.push(a.axis === 'v' ? [a.pos, b.pos] : [b.pos, a.pos]);
  }
  point_list.push(endPoint(target, list[list.length - 1], false));
  return point_list;
}

/**
 * 连线在节点边上的端点。
 * @param {object} box 节点框
 * @param {object} segment 首段或末段
 * @param {boolean} at_start 是否为起点
 * @returns {[number, number]} 像素坐标
 */
function endPoint(box, segment, at_start) {
  // 起点处沿线段方向离开节点；终点处沿线段方向进入节点
  const dir = at_start ? segment.dir : (segment.dir + 2) % 4;
  const side = SIDE_OF_EXIT[dir];
  const offset = segment.axis === 'v' ? segment.pos - box.cx : segment.pos - box.cy;
  const edge = boundaryAt(box, side, offset);
  return segment.axis === 'v' ? [segment.pos, edge] : [edge, segment.pos];
}

/**
 * 节点某侧在给定偏移处的边界坐标。
 * @param {object} box 节点框
 * @param {string} side top、bottom、left、right
 * @param {number} offset 相对节点中心的偏移
 * @returns {number} 边界的 y（上下侧）或 x（左右侧）
 */
function boundaryAt(box, side, offset) {
  const shape = box.node.shape;
  const half_w = box.w / 2;
  const half_h = box.h / 2;
  if (shape === 'diamond') {
    const ratio = Math.min(1, Math.abs(offset) / (side === 'top' || side === 'bottom' ? half_w : half_h));
    const inset = ratio * (side === 'top' || side === 'bottom' ? half_h : half_w);
    return { top: box.y + inset, bottom: box.y + box.h - inset, left: box.x + inset, right: box.x + box.w - inset }[side];
  }
  if (shape === 'circle') {
    const radius = half_w;
    const inset = radius - Math.sqrt(Math.max(0, radius * radius - offset * offset));
    return { top: box.y + inset, bottom: box.y + box.h - inset, left: box.x + inset, right: box.x + box.w - inset }[side];
  }
  if (shape === 'cylinder' && (side === 'top' || side === 'bottom')) {
    const radius_y = box.node.cap / 2;
    const inset = radius_y - radius_y * Math.sqrt(Math.max(0, 1 - (offset / half_w) ** 2));
    return side === 'top' ? box.y + inset : box.y + box.h - inset;
  }
  return { top: box.y, bottom: box.y + box.h, left: box.x, right: box.x + box.w }[side];
}

/**
 * 放全部文字：分组标题、泳道名、连线标签、多重性（标签先放，多重性小，贴着两端找空处）。返回各自的位置与放不下的文字。
 * @param {object} grid 网格
 * @param {object} geometry 像素排版
 * @param {object[]} route_list 路线
 * @param {object} option 参数（活动图的守卫贴着判断放）
 * @returns {object} 文字位置与失败清单
 */
function placeTexts(grid, geometry, route_list, option) {
  const obstacle_list = [];
  const add = (x1, y1, x2, y2, kind, owner) => obstacle_list.push({ x1: Math.min(x1, x2), y1: Math.min(y1, y2), x2: Math.max(x1, x2), y2: Math.max(y1, y2), kind, owner });
  for (const box of geometry.node_box.values()) add(box.x - 2, box.y - 2, box.x + box.w + 2, box.y + box.h + 2, 'node', box.node.id);
  for (const route of route_list) {
    const point_list = geometry.edge_point.get(route.edge.id);
    for (let index = 0; index + 1 < point_list.length; index += 1) {
      const [[x1, y1], [x2, y2]] = [point_list[index], point_list[index + 1]];
      add(x1 - 1, y1 - 1, x2 + 1, y2 + 1, 'line', route.edge.id);
    }
    for (const [head, at_start] of [[route.edge.head_start, true], [route.edge.head_end, false]]) {
      if (!head) continue;
      const tip = at_start ? point_list[0] : point_list[point_list.length - 1];
      const near = at_start ? point_list[1] : point_list[point_list.length - 2];
      const [ux, uy] = [Math.sign(tip[0] - near[0]), Math.sign(tip[1] - near[1])];
      const [bx, by] = [tip[0] - ux * head.length, tip[1] - uy * head.length];
      add(Math.min(tip[0], bx) - (uy ? head.half : 0) - 1, Math.min(tip[1], by) - (ux ? head.half : 0) - 1, Math.max(tip[0], bx) + (uy ? head.half : 0) + 1, Math.max(tip[1], by) + (ux ? head.half : 0) + 1, 'line', route.edge.id);
    }
  }
  for (const frame of geometry.group_frame.values()) {
    add(frame.left - 1, frame.top - 1, frame.right + 1, frame.top + 1, 'line', frame.group.id);
    add(frame.left - 1, frame.bottom - 1, frame.right + 1, frame.bottom + 1, 'line', frame.group.id);
    add(frame.left - 1, frame.top - 1, frame.left + 1, frame.bottom + 1, 'line', frame.group.id);
    add(frame.right - 1, frame.top - 1, frame.right + 1, frame.bottom + 1, 'line', frame.group.id);
  }
  const pool = [...geometry.group_frame.values()].find((frame) => frame.group.kind === 'pool');
  for (const x of geometry.separator_list) add(x - 1, pool.top, x + 1, pool.bottom, 'line', 'lane');
  // 文字不能越出图的边界，越出也算压住
  const outside = (rect) => rect.x1 < 2 || rect.y1 < 2 || rect.x2 > geometry.width - 2 || rect.y2 > geometry.height - 2;
  const hit = (rect) => outside(rect) || obstacle_list.some((item) => rect.x1 < item.x2 && item.x1 < rect.x2 && rect.y1 < item.y2 && item.y1 < rect.y2);
  const overlapArea = (rect) =>
    obstacle_list.reduce((sum, item) => sum + Math.max(0, Math.min(rect.x2, item.x2) - Math.max(rect.x1, item.x1)) * Math.max(0, Math.min(rect.y2, item.y2) - Math.max(rect.y1, item.y1)), 0);
  const failure_list = [];
  const title_box = new Map();
  const lane_box = [];

  // 泳道名：每条泳道的标题带里居中
  if (pool) {
    const header_top = pool.band_top;
    const edge_list = [pool.left, ...geometry.separator_list, pool.right];
    grid.lane_list.forEach((lane, index) => {
      const center = (edge_list[index] + edge_list[index + 1]) / 2;
      const rect = { x: Math.round(center - lane.name.width / 2), y: header_top + 4, w: lane.name.width, h: lane.name.height };
      lane_box.push(rect);
      add(rect.x, rect.y, rect.x + rect.w, rect.y + rect.h, 'label', 'lane');
    });
    add(pool.left, pool.band_bottom - 1, pool.right, pool.band_bottom + 1, 'line', 'lane');
  }

  // 分组标题：标题带里从左往右找第一个不压线的位置
  for (const frame of geometry.group_frame.values()) {
    if (frame.group.kind === 'pool') continue;
    const { width, height } = frame.group.title;
    let chosen = null;
    for (let x = frame.left + 8; x + width <= frame.right - 6; x += 6) {
      const rect = { x1: x - 2, y1: frame.band_top + 3, x2: x + width + 2, y2: frame.band_top + 3 + height };
      if (!hit(rect)) {
        chosen = { x, y: frame.band_top + 4, w: width, h: height };
        break;
      }
    }
    if (!chosen) {
      chosen = { x: frame.left + 8, y: frame.band_top + 4, w: width, h: height };
      // 标题左起第一条挡住它的线：把框内左侧留白加宽到标题能放在这条线左边
      const band = { x1: frame.left + 6, y1: frame.band_top + 3, x2: frame.right, y2: frame.band_top + 3 + height };
      const block_x = Math.min(...obstacle_list.filter((item) => item.kind === 'line' && item.x1 > band.x1 && item.x1 < band.x2 && item.y1 < band.y2 && band.y1 < item.y2).map((item) => item.x1), frame.right);
      failure_list.push({ kind: 'title', frame, deficit: Math.ceil(frame.left + 8 + width + 6 - block_x) });
    }
    title_box.set(frame.group.id, chosen);
    add(chosen.x, chosen.y, chosen.x + chosen.w, chosen.y + chosen.h, 'label', frame.group.id);
  }

  // 连线标签：先试选定的线段，再试其余线段；都不行时取压得最少的位置并记为失败
  const label_box = new Map();
  for (const route of route_list) {
    const size = route.edge.label;
    if (!size) continue;
    const point_list = geometry.edge_point.get(route.edge.id);
    const segment_order = route.segment_list.map((_, index) => index).sort((a, b) => Math.abs(a - route.label_index) - Math.abs(b - route.label_index) || a - b);
    let chosen = null;
    let fallback = null;
    for (const index of segment_order) {
      const anchor_start = option.label_rule === 'first' && index === 0 && route.edge.from !== route.edge.to;
      const candidate_list = labelCandidates(point_list[index], point_list[index + 1], size, route.segment_list.length === 1, anchor_start);
      chosen = candidate_list.find((rect) => !hit(rectOf(rect)));
      if (chosen) break;
      if (index === route.label_index) fallback = candidate_list.reduce((best, rect) => (overlapArea(rectOf(rect)) < overlapArea(rectOf(best)) ? rect : best), candidate_list[0]);
    }
    if (!chosen) {
      chosen = fallback;
      const index = route.label_index;
      failure_list.push({ kind: 'label', route, deficit: labelDeficit(obstacle_list, point_list[index], point_list[index + 1], size, route.segment_list.length === 1, geometry) });
    }
    label_box.set(route.edge.id, chosen);
    // 别的标签要离它远一些，两条线的标签挨在一起会被读成一句
    add(chosen.x - LABEL_SPACING, chosen.y - LABEL_SPACING / 2, chosen.x + chosen.w + LABEL_SPACING, chosen.y + chosen.h + LABEL_SPACING / 2, 'label', route.edge.id);
  }

  // 多重性：贴着两端、在节点外侧，避开端点符号
  const mult_box = new Map();
  for (const route of route_list) {
    for (const [key, at_start] of [['from_mult', true], ['to_mult', false]]) {
      const size = route.edge[key];
      if (!size) continue;
      const point_list = geometry.edge_point.get(route.edge.id);
      const tip = at_start ? point_list[0] : point_list[point_list.length - 1];
      const near = at_start ? point_list[1] : point_list[point_list.length - 2];
      const head = at_start ? route.edge.head_start : route.edge.head_end;
      const clear = (head ? head.half : 0) + 4;
      const candidate_list = multCandidates(tip, near, size, clear);
      const chosen = candidate_list.find((rect) => !hit(rectOf(rect))) || candidate_list[0];
      if (hit(rectOf(chosen))) failure_list.push({ kind: 'mult', route, at_start });
      mult_box.set(`${route.edge.id}:${key}`, chosen);
      add(chosen.x - 1, chosen.y - 1, chosen.x + chosen.w + 1, chosen.y + chosen.h + 1, 'label', route.edge.id);
    }
  }
  return { title_box, lane_box, mult_box, label_box, failure_list };
}

/**
 * 标签在所在线段旁还差多少长度：分别看线的两侧，找沿线方向最长的一段空当，与标签所需的长度相比，取差得少的一侧。
 * @param {object[]} obstacle_list 障碍
 * @param {[number, number]} from 线段起点
 * @param {[number, number]} to 线段终点
 * @param {{ width: number, height: number }} size 标签尺寸
 * @param {boolean} only 是否为整条连线唯一的一段（标签不越过两端）
 * @param {object} geometry 像素排版（图的边界）
 * @returns {number} 还差的像素（不差时为 0）
 */
function labelDeficit(obstacle_list, from, to, size, only, geometry) {
  const horizontal = from[1] === to[1];
  const along = horizontal ? 0 : 1;
  const extent = horizontal ? size.width : size.height;
  const thick = horizontal ? size.height : size.width;
  const low = Math.min(from[along], to[along]) - (only ? 0 : extent / 2);
  const high = Math.max(from[along], to[along]) + (only ? 0 : extent / 2);
  const line = horizontal ? from[1] : from[0];
  const limit = horizontal ? geometry.height : geometry.width;
  let best = Infinity;
  for (const [band_low, band_high] of [[line - LABEL_GAP - thick, line - LABEL_GAP], [line + LABEL_GAP, line + LABEL_GAP + thick]]) {
    if (band_low < 2 || band_high > limit - 2) continue;
    const blocked = obstacle_list
      .filter((item) => (horizontal ? item.y1 < band_high && band_low < item.y2 : item.x1 < band_high && band_low < item.x2))
      .map((item) => (horizontal ? [item.x1, item.x2] : [item.y1, item.y2]))
      .sort((a, b) => a[0] - b[0]);
    let longest = 0;
    let cursor = low;
    for (const [start, end] of blocked) {
      if (start > cursor) longest = Math.max(longest, Math.min(start, high) - cursor);
      cursor = Math.max(cursor, end);
      if (cursor >= high) break;
    }
    if (cursor < high) longest = Math.max(longest, high - cursor);
    best = Math.min(best, extent + 6 - longest);
  }
  return Math.max(0, Math.ceil(best === Infinity ? extent : best));
}

/**
 * 文字框加 2 像素留白后的矩形。
 * @param {{ x: number, y: number, w: number, h: number }} box 文字框
 * @returns {{ x1: number, y1: number, x2: number, y2: number }} 矩形
 */
function rectOf(box) {
  return { x1: box.x - 2, y1: box.y - 1, x2: box.x + box.w + 2, y2: box.y + box.h + 1 };
}

/**
 * 连线标签在一段线旁的候选位置：横线上方优先、再下方，竖线右侧优先、再左侧。
 * 一般从中点向两端逐步错开；活动图的守卫从线段起点（判断一侧）开始往后排。
 * @param {[number, number]} from 线段起点
 * @param {[number, number]} to 线段终点
 * @param {{ width: number, height: number }} size 标签尺寸
 * @param {boolean} only 是否为整条连线唯一的一段（直线连接，两端都是节点，标签不越过线段两端）
 * @param {boolean} anchor_start 是否从起点排起
 * @returns {Array<{ x: number, y: number, w: number, h: number }>} 候选位置
 */
function labelCandidates(from, to, size, only, anchor_start) {
  const { width, height } = size;
  const horizontal = from[1] === to[1];
  const along = horizontal ? 0 : 1;
  const extent = horizontal ? width : height;
  const low = Math.min(from[along], to[along]);
  const high = Math.max(from[along], to[along]);
  // 标签沿线方向的起点（左或上）的候选，按优先顺序
  const start_list = [];
  if (anchor_start) {
    const sign = Math.sign(to[along] - from[along]);
    for (let shift = 0; shift <= Math.max(0, high - low - extent - 8); shift += horizontal ? 6 : 4) {
      start_list.push(sign > 0 ? from[along] + 6 + shift : from[along] - 6 - extent - shift);
    }
  } else {
    const middle = (low + high) / 2;
    const span = Math.max(0, (high - low) / 2 - (only ? extent / 2 : 0));
    for (let shift = 0; shift <= span + 0.1; shift += horizontal ? 6 : 4) {
      for (const sign of shift ? [-1, 1] : [1]) start_list.push(middle + sign * shift - extent / 2);
    }
  }
  const across_list = horizontal ? [from[1] - LABEL_GAP - height, from[1] + LABEL_GAP + 1] : [from[0] + LABEL_GAP + 1, from[0] - LABEL_GAP - width];
  const list = [];
  for (const across of across_list) {
    for (const start of start_list) {
      list.push(horizontal ? { x: Math.round(start), y: Math.round(across), w: width, h: height } : { x: Math.round(across), y: Math.round(start), w: width, h: height });
    }
  }
  return list;
}

/**
 * 多重性的候选位置：紧挨节点、在线的两侧，与端点符号错开。
 * @param {[number, number]} tip 端点（节点边上）
 * @param {[number, number]} near 端点所在线段的另一端
 * @param {{ width: number, height: number }} size 文字尺寸
 * @param {number} clear 与线的距离
 * @returns {Array<{ x: number, y: number, w: number, h: number }>} 候选位置
 */
function multCandidates(tip, near, size, clear) {
  const { width, height } = size;
  const list = [];
  if (tip[0] === near[0]) {
    const outward = Math.sign(near[1] - tip[1]);
    for (const step of [0, 4, 8, 12]) {
      const y = outward > 0 ? tip[1] + 3 + step : tip[1] - 3 - height - step;
      list.push({ x: Math.round(tip[0] + clear), y: Math.round(y), w: width, h: height }, { x: Math.round(tip[0] - clear - width), y: Math.round(y), w: width, h: height });
    }
  } else {
    const outward = Math.sign(near[0] - tip[0]);
    for (const step of [0, 4, 8, 12]) {
      const x = outward > 0 ? tip[0] + 4 + step : tip[0] - 4 - width - step;
      list.push({ x: Math.round(x), y: Math.round(tip[1] - clear - height), w: width, h: height }, { x: Math.round(x), y: Math.round(tip[1] + clear), w: width, h: height });
    }
  }
  return list;
}

/**
 * 按放不下的文字加宽相关的通道，每处文字最多加三次：
 * - 标签所在的是通道里的道，给这条道加预留（竖通道加在道右侧，横通道加在道上方）；
 * - 标签所在的是节点中线上的段，按沿线最长空当还差的长度加宽它跨过或伸进的通道；通道里有分组边框时加在框外的中间区；
 * - 多重性放不下，加宽端点外侧的通道；分组标题被穿过的线挡住，按差额加大分组左侧框内的留白。
 * @param {object[]} failure_list 放不下的文字
 * @param {object} geometry 本轮像素排版
 * @param {object} tuning 加宽量（就地修改）
 * @returns {boolean} 是否做了调整（没有可调的就不再重排）
 */
function enlargeForFailures(failure_list, geometry, tuning) {
  let changed = false;
  const raise = (map, key, need) => {
    if ((map.get(key) || 0) >= need) return;
    map.set(key, need);
    changed = true;
  };
  for (const failure of failure_list) {
    const attempt_key = failure.kind === 'title' ? `title:${failure.frame.group.id}` : `${failure.kind}:${failure.route.edge.id}:${failure.at_start ? 1 : 0}`;
    const attempt = tuning.attempt.get(attempt_key) || 0;
    if (attempt >= MAX_ATTEMPT) continue;
    tuning.attempt.set(attempt_key, attempt + 1);
    if (failure.kind === 'title') {
      const group = failure.frame.group;
      const current = geometry.v_layout[group.c1].region_size.get(`H${group.depth}`);
      raise(tuning.region_min, `v${group.c1}:H${group.depth}`, current + Math.max(8, failure.deficit));
      continue;
    }
    const route = failure.route;
    const point_list = geometry.edge_point.get(route.edge.id);
    if (failure.kind === 'mult') {
      const tip = failure.at_start ? point_list[0] : point_list[point_list.length - 1];
      const near = failure.at_start ? point_list[1] : point_list[point_list.length - 2];
      const size = route.edge[failure.at_start ? 'from_mult' : 'to_mult'];
      const vertical = tip[0] === near[0];
      const axis = vertical ? 'h' : 'v';
      const probe = vertical ? tip[1] + Math.sign(near[1] - tip[1]) * 10 : tip[0] + Math.sign(near[0] - tip[0]) * 10;
      const gutter = nearestGutter(geometry, axis, probe);
      widenGutter(geometry, tuning, axis, gutter, (vertical ? size.height : size.width) + 8, raise);
      continue;
    }
    const segment = route.segment_list[route.label_index];
    const size = route.edge.label;
    if (segment.gutter) {
      const want = (segment.axis === 'v' ? size.width : size.height) + LABEL_GAP;
      raise(tuning.extra, segment.uid, (tuning.extra.get(segment.uid) || 0) + want);
      continue;
    }
    // 竖段的标签在横通道里，要加高；横段的标签在竖通道里，要加宽
    const [from, to] = [point_list[segment.index], point_list[segment.index + 1]];
    const axis = segment.axis === 'v' ? 'h' : 'v';
    const gutter = nearestGutter(geometry, axis, segment.axis === 'v' ? (from[1] + to[1]) / 2 : (from[0] + to[0]) / 2);
    // 按沿线最长空当还差的长度加宽；直连两个节点的一段同时要放两端的多重性
    const mult_list = route.segment_list.length === 1 ? [route.edge.from_mult, route.edge.to_mult].filter(Boolean) : [];
    const mult_need = attempt === 0 ? mult_list.reduce((sum, item) => sum + (segment.axis === 'v' ? item.height : item.width) + 8, 0) : 0;
    widenGutter(geometry, tuning, axis, gutter, Math.max(8, failure.deficit + 4) + mult_need, raise);
  }
  return changed;
}

/**
 * 在一条通道现有宽度上再加一些：通道里有分组边框时加在框外的中间区，否则加在整条通道上。
 * @param {object} geometry 本轮像素排版
 * @param {object} tuning 加宽量
 * @param {string} axis v 或 h
 * @param {number} gutter 通道序号
 * @param {number} add 要加的像素
 * @param {Function} raise 记录加宽量的函数
 * @returns {void}
 */
function widenGutter(geometry, tuning, axis, gutter, add, raise) {
  const layout = (axis === 'v' ? geometry.v_layout : geometry.h_layout)[gutter];
  const part_list = geometry.grid_parts[axis][gutter];
  const region = part_list.find((part) => part.kind === 'region' && (part.key === 'M' || part.key === 'LL')) || part_list.find((part) => part.kind === 'region');
  // 区里的道居中排开，加宽量只有一半落在道的某一侧，所以有道时加倍
  const has_track = geometry.cluster_list.some((cluster) => cluster.axis === axis && cluster.line === 2 * gutter && cluster.region === region.key);
  const amount = has_track ? add * 2 : add;
  if (part_list.some((part) => part.kind === 'barrier')) raise(tuning.region_min, `${axis}${gutter}:${region.key}`, layout.region_size.get(region.key) + amount);
  else raise(tuning.gutter_min, `${axis}${gutter}`, layout.size + amount);
}

/**
 * 离给定像素坐标最近的通道。
 * @param {object} geometry 像素排版
 * @param {string} axis v 表示竖通道（按 x 找），h 表示横通道（按 y 找）
 * @param {number} coordinate 像素坐标
 * @returns {number} 通道序号
 */
function nearestGutter(geometry, axis, coordinate) {
  const place = axis === 'v' ? geometry.x_place : geometry.y_place;
  const layout_list = axis === 'v' ? geometry.v_layout : geometry.h_layout;
  let best = 0;
  let best_distance = Infinity;
  place.gutter_at.forEach((at, index) => {
    const end = at + layout_list[index].size;
    const distance = coordinate < at ? at - coordinate : coordinate > end ? coordinate - end : 0;
    if (distance < best_distance) {
      best = index;
      best_distance = distance;
    }
  });
  return best;
}
