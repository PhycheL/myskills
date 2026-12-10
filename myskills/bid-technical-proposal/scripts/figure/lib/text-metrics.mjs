/**
 * 文字宽度估算：生成脚本在 Node 里算框的大小，不开浏览器，所以按字形宽度表估算。
 *
 * 宽度表在本机 Chrome 里用苹方（PingFang SC）实测：汉字与全角标点 1 个字号宽；
 * 半角字符按下表（千分之一字号）。估算值略放大，宁宽勿窄；实际是否放得下由 render-figures.mjs 在浏览器里复查。
 */

/** 半角字符 32～126 的宽度（千分之一字号），常规字重 */
const ASCII_WIDTH_REGULAR = [
  333, 333, 427, 600, 600, 970, 726, 244, 333, 333, 506, 605, 264, 605, 264, 500, 600, 401, 600, 600, 600, 600, 600, 547, 600, 600, 264, 264, 605, 605, 605, 537,
  858, 657, 677, 728, 706, 637, 577, 748, 720, 237, 517, 690, 588, 882, 719, 767, 642, 767, 676, 632, 619, 714, 639, 930, 637, 662, 624, 333, 500, 333, 518, 500,
  333, 559, 586, 547, 586, 555, 343, 591, 556, 256, 267, 529, 235, 855, 559, 586, 586, 586, 365, 505, 355, 560, 482, 755, 509, 496, 487, 333, 195, 333, 500,
];

/** 半角字符 32～126 的宽度（千分之一字号），粗体 */
const ASCII_WIDTH_BOLD = [
  333, 333, 488, 600, 600, 996, 751, 281, 333, 333, 516, 605, 275, 605, 275, 500, 600, 410, 600, 600, 600, 600, 600, 553, 600, 600, 275, 275, 605, 605, 605, 558,
  866, 679, 690, 732, 720, 642, 582, 756, 736, 257, 538, 714, 592, 903, 732, 775, 655, 775, 697, 651, 615, 734, 659, 953, 664, 691, 639, 333, 500, 333, 545, 500,
  333, 572, 602, 561, 602, 567, 347, 602, 577, 275, 276, 553, 254, 884, 581, 600, 602, 602, 374, 525, 362, 582, 506, 777, 537, 526, 506, 333, 214, 333, 500,
];

/** 不足一个字号宽的非 ASCII 字符（千分之一字号） */
const NARROW_WIDTH_MAP = { '“': 614, '”': 614, '‘': 300, '’': 300, '«': 565, '»': 565, '·': 500, '×': 605, '°': 400, '±': 605 };

/** 估算放大系数 */
const WIDTH_SAFETY = 1.03;

/**
 * 估算一行文字的像素宽度。
 * @param {string} text 一行文字（不含换行）
 * @param {number} font_size 字号（像素）
 * @param {boolean} [bold] 是否粗体
 * @returns {number} 宽度（像素，向上取整）
 */
export function textWidth(text, font_size, bold = false) {
  const table = bold ? ASCII_WIDTH_BOLD : ASCII_WIDTH_REGULAR;
  let total = 0;
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    if (code >= 32 && code <= 126) total += table[code - 32];
    else if (NARROW_WIDTH_MAP[char]) total += NARROW_WIDTH_MAP[char];
    else total += 1000;
  }
  return Math.ceil((total / 1000) * font_size * WIDTH_SAFETY);
}

/**
 * 多行文字里最宽一行的像素宽度。
 * @param {string[]} line_list 各行文字
 * @param {number} font_size 字号（像素）
 * @param {boolean} [bold] 是否粗体
 * @returns {number} 宽度（像素）
 */
export function blockWidth(line_list, font_size, bold = false) {
  return line_list.reduce((max, line) => Math.max(max, textWidth(line, font_size, bold)), 0);
}

/**
 * 按定义里写的换行符把文字拆成行；空串得到空数组。
 * @param {string|undefined} text 文字
 * @returns {string[]} 各行
 */
export function splitLines(text) {
  if (text === undefined || text === null || text === '') return [];
  return String(text).split('\n');
}

/**
 * 一行的“字数”：汉字与全角字符算 1，半角字符算 0.5，用于提示每行是否过长。
 * @param {string} line 一行文字
 * @returns {number} 字数
 */
export function lineCharCount(line) {
  let count = 0;
  for (const char of String(line)) count += char.codePointAt(0) < 256 ? 0.5 : 1;
  return count;
}
