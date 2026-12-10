/**
 * 定义检查的公用函数：按“约定好的字段，不符合就报错”的原则，逐项给出看得懂的中文报错。
 * 报错带字段路径，如 edges[3].from，写图的人照着路径就能找到。
 */

/**
 * 新建一份问题清单：error 是必须改的错，warn 是“需留意”。
 * @returns {{ error_list: string[], warn_list: string[], error: Function, warn: Function }} 问题清单
 */
export function createIssueList() {
  const issue = { error_list: [], warn_list: [] };
  issue.error = (path, message) => issue.error_list.push(path ? `${path}：${message}` : message);
  issue.warn = (path, message) => issue.warn_list.push(path ? `${path}：${message}` : message);
  return issue;
}

/**
 * 拼字段路径：顶层字段不带前导点。
 * @param {string} path 对象路径（顶层为空串）
 * @param {string} key 字段名
 * @returns {string} 如 edges[3].from 或 edges
 */
function fieldPath(path, key) {
  return path ? `${path}.${key}` : key;
}

/**
 * 判断是否为普通对象（不是数组、不是 null）。
 * @param {unknown} value 值
 * @returns {boolean} 是否为对象
 */
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 检查对象只含约定的字段；多出的字段多半是拼错了，报错并列出可用字段。
 * @param {object} object 被检查的对象
 * @param {string} path 字段路径
 * @param {string[]} allowed_list 可用字段
 * @param {object} issue 问题清单
 * @returns {void}
 */
export function checkKeys(object, path, allowed_list, issue) {
  for (const key of Object.keys(object)) {
    if (!allowed_list.includes(key)) issue.error(path, `没有“${key}”这个字段（可用：${allowed_list.join('、')}）`);
  }
}

/**
 * 检查字符串字段。
 * @param {object} object 所在对象
 * @param {string} key 字段名
 * @param {string} path 对象路径
 * @param {object} issue 问题清单
 * @param {{ required?: boolean, allow_empty?: boolean }} [option] 是否必填、是否允许空串
 * @returns {boolean} 字段合格（或选填且未写）时为 true
 */
export function checkString(object, key, path, issue, option = {}) {
  const value = object[key];
  if (value === undefined) {
    if (option.required) issue.error(path, `缺少“${key}”`);
    return !option.required;
  }
  if (typeof value !== 'string') {
    issue.error(fieldPath(path, key), `应为字符串，现在是 ${JSON.stringify(value)}`);
    return false;
  }
  if (!option.allow_empty && value.trim() === '') {
    issue.error(fieldPath(path, key), '不能为空');
    return false;
  }
  return true;
}

/**
 * 检查取值是否在约定的几个值里。
 * @param {object} object 所在对象
 * @param {string} key 字段名
 * @param {string} path 对象路径
 * @param {string[]} value_list 可用取值
 * @param {object} issue 问题清单
 * @param {boolean} [required] 是否必填
 * @returns {boolean} 合格（或选填且未写）时为 true
 */
export function checkEnum(object, key, path, value_list, issue, required = false) {
  const value = object[key];
  if (value === undefined) {
    if (required) issue.error(path, `缺少“${key}”（可选：${value_list.join('、')}）`);
    return !required;
  }
  if (!value_list.includes(value)) {
    issue.error(fieldPath(path, key), `取值 ${JSON.stringify(value)} 不对（可选：${value_list.join('、')}）`);
    return false;
  }
  return true;
}

/**
 * 检查正整数字段（行号、列号从 1 开始）。
 * @param {object} object 所在对象
 * @param {string} key 字段名
 * @param {string} path 对象路径
 * @param {object} issue 问题清单
 * @param {boolean} [required] 是否必填
 * @returns {boolean} 合格（或选填且未写）时为 true
 */
export function checkPositiveInt(object, key, path, issue, required = true) {
  const value = object[key];
  if (value === undefined) {
    if (required) issue.error(path, `缺少“${key}”（从 1 开始的整数）`);
    return !required;
  }
  if (!Number.isInteger(value) || value < 1) {
    issue.error(fieldPath(path, key), `应为从 1 开始的整数，现在是 ${JSON.stringify(value)}`);
    return false;
  }
  return true;
}

/**
 * 检查布尔字段。
 * @param {object} object 所在对象
 * @param {string} key 字段名
 * @param {string} path 对象路径
 * @param {object} issue 问题清单
 * @returns {boolean} 合格（或未写）时为 true
 */
export function checkBoolean(object, key, path, issue) {
  if (object[key] === undefined || typeof object[key] === 'boolean') return true;
  issue.error(fieldPath(path, key), `应为 true 或 false，现在是 ${JSON.stringify(object[key])}`);
  return false;
}

/**
 * 检查数组字段：必须是数组，且（必填时）不能为空。
 * @param {object} object 所在对象
 * @param {string} key 字段名
 * @param {string} path 对象路径
 * @param {object} issue 问题清单
 * @param {boolean} [required] 是否必填
 * @returns {boolean} 合格（或选填且未写）时为 true
 */
export function checkArray(object, key, path, issue, required = true) {
  const value = object[key];
  if (value === undefined) {
    if (required) issue.error(path, `缺少“${key}”（数组）`);
    return !required;
  }
  if (!Array.isArray(value)) {
    issue.error(fieldPath(path, key), '应为数组');
    return false;
  }
  if (required && value.length === 0) {
    issue.error(fieldPath(path, key), '不能为空数组');
    return false;
  }
  return true;
}

/**
 * 检查标识：字母开头，只含字母、数字、下划线、短横线，且不重复。
 * @param {object} object 所在对象
 * @param {string} path 对象路径
 * @param {Set<string>} seen_set 已用过的标识
 * @param {object} issue 问题清单
 * @returns {boolean} 合格时为 true
 */
export function checkId(object, path, seen_set, issue) {
  if (!checkString(object, 'id', path, issue, { required: true })) return false;
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(object.id)) {
    issue.error(fieldPath(path, 'id'), `“${object.id}”不合规：用字母开头，只含字母、数字、下划线、短横线`);
    return false;
  }
  if (seen_set.has(object.id)) {
    issue.error(fieldPath(path, 'id'), `“${object.id}”重复`);
    return false;
  }
  seen_set.add(object.id);
  return true;
}
