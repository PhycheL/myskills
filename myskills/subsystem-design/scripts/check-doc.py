r"""检查一份分系统设计文档的结构与格式，列出问题和统计。

文档的章节框架由使用者给定、并不固定，所以检查分组：与框架无关的几组一直查，与框架有关的几组按参数查。
开头先打印本次各组查不查，接着是功能小节的统计、全文统计，最后是问题清单。

一直查：
- 图：图片行的下一行是与替代文字相同的图注“图 X-Y 名称”；图前四行内有引出句（……如图 X-Y 所示）；
  图注后的第一段以“图 X-Y 中，”开头；图片文件存在（按文档所在目录解析）；界面截图以外的图有同名的 .html 图源。
- 表：表注“表 X-Y 名称”在表格上方，出表之前正文引用过它。
- 编号：图号、表号在各章内从 1 起按出现顺序连续；正文引用的图号、表号都找得到。
- 写法：不用加粗、代码块、行内代码；正文与引用的图定义（.json）不出现禁用词。缺省的禁用词包含标注实现状态的说法、越界的前后端与底层机制词、绘图口头词（分区、功能框、原子框）及 Mermaid（见 FORBID_WORD_LIST）。
- 统计：全文字数、图数、表数与粗估页数；正文里出现的英文词（供逐个过目，不算问题）。

按参数查：
- 照抄技术要求：某一章的正文与技术要求文件某一节的正文逐字相同。这一章是原文，不查写法与表注，也不列英文词。
- 对照层次框图：某一章的各级标题与层次框图（layer-diagram 技能的定义）的层、分区、功能框一一对应。
  层的标题比章标题多一个井号，写“章.层 层名”；分区再多一个，写“章.层.分区 分区名”；功能框再多一个，
  写“章.层.分区.框 功能框名”。没有分区名的一组功能框直接挂在层下、与分区同级，写“章.层.序号 功能框名”。
  层间说明（support）与数据源不设标题。这一章里以“章.”开头、井号个数在这三级以内的标题都参与对照。
- 功能小节：逐项功能展开的最末一级小节。给了层次框图时就是各功能框的小节；没给时由 --func-chapter、--func-level 指定；
  都没给时不分功能小节。对每个功能小节打印字数、图数与其下的分段标题，并查：图数不少于 --min-figures；
  不设“设计要点”“处理流程”“数据设计”“接口设计”“异常处理”这类通用的分段标题（内容应并进概述、图后说明或正文）。
- 原型标注：界面截图（图文件名以 --ui-prefix 开头）的图名以“（原型）”结尾。

用法：
  python3 <技能目录>/scripts/check-doc.py <文档.md> [参数]

参数：
  --chapter-level N      章标题的井号个数，缺省 2（文档以“# 文档名”开头、章写成“## 1 技术要求”时）。
                         章标题以章号加空格开头；到下一个同级或更高级的标题之前都算这一章。
照抄技术要求（三项一起给才查）：
  --req-file 文件         技术要求文件（Markdown）。
  --req-section 节号      照抄的节，如 3.2：取以“3.2 ”开头的标题之下、下一个同级或更高级标题之前的正文。
  --req-chapter 章号      照抄进的章，如 1：取章标题之下、下一章之前的正文。两者去掉首尾空行后比较。
对照层次框图（前三项一起给才查）：
  --layers-file 文件      层次框图的定义（JSON）：{ "diagrams": [ { "id", "layers": [ { "name", "zones": [ { "name", "atoms" } ] } ] } ] }，
                         layers 自上而下书写，与 layer-diagram 技能的定义相同。
  --layers-id 图的id      要对照的那张图的 id；没写 id 的图按 diagram-1、diagram-2 …… 的次序称呼。
  --layers-chapter 章号   按层次框图设标题的章，如 3。
  --layers-order 次序     bottom-up：从图里最下面一层写起（缺省）；top-down：从最上面一层写起。
功能小节（没给层次框图时用，两项一起给）：
  --func-chapter 章号     功能小节所在的章。
  --func-level N         功能小节标题的井号个数，如 4 表示“#### 4.2.1 用户登录”这一级；要大于 --chapter-level。
                         只认以“章号.”开头的标题，没有编号的分段标题不算功能小节。
其他：
  --min-figures N        每个功能小节至少几张图，缺省 0（不强制每节图数）；给正整数时检查每节不少于 N 张。
  --no-generic-titles    不查功能小节里的通用分段标题。
  --ui-prefix 前缀        界面截图的图文件名前缀，缺省 ui-。这些图不要求 .html 图源。
  --no-prototype-mark    不要求界面截图的图名以“（原型）”结尾（缺省要求，投标文档要这样标）。
  --forbid 词,词          追加禁用词，逗号分隔，如不宜写进文档的框架、中间件、数据库产品名。

例子：
  投标文档，三章：第 1 章逐字照抄技术要求 3.2 节，第 2 章总体设计，第 3 章按层次框图自下而上逐项展开：
    python3 <技能目录>/scripts/check-doc.py 3.2-某工具.md \
        --req-file 技术要求.md --req-section 3.2 --req-chapter 1 \
        --layers-file 层次框图.json --layers-id tool-3-2 --layers-chapter 3 \
        --forbid MySQL,Redis,Kafka

  普通概要设计：没有层次框图、没有照抄的章，功能在第 4 章的四级小节（####）里逐项展开，
  小节里允许“处理流程”“接口设计”这类分段，界面图不标“（原型）”，每节至少 1 张图：
    python3 <技能目录>/scripts/check-doc.py 概要设计.md --func-chapter 4 --func-level 4 \
        --no-generic-titles --no-prototype-mark --min-figures 1

  只查图、表、编号与写法，不分功能小节；文档没有“# 文档名”，章标题写成“# 1 范围”：
    python3 <技能目录>/scripts/check-doc.py 设计说明.md --chapter-level 1

有问题时逐条打印并以退出码 1 结束，统计照常打印；参数用错、输入文件找不到或读不懂时以退出码 2 结束。
"""
import argparse
import json
import re
import sys
from pathlib import Path

FORBID_WORD_LIST = [
    '现有系统', '现有界面', '已实现', '已经实现', '待开发', '尚未实现', '延展', '系统截图',
    'Mermaid', '分区', '功能框', '原子框',
    '前端界面', '工作台', '浏览器', '服务端', '长连接', '推送通道', '状态轮询', '顺序轮询', '停止轮询', 'WebSocket',
    '环形缓冲', '环形缓存', '异步队列', '空间网格', '四叉树', '滑动缓存', '内核计数', '操作系统内核',
    '并发槽位', '工作槽', '多线程', '子进程', '隔离进程', '对数分桶', '时延分桶', '光栅化', '防抖', '深拷贝', '乐观锁',
]
FIGURE_TEXT_KEY_SET = {'title', 'name', 'text', 'label', 'guard', 'note', 'activity', 'attributes'}
GENERIC_BLOCK_TITLE_LIST = ['设计要点', '处理流程', '数据设计', '接口设计', '异常处理']
PROTOTYPE_MARK = '（原型）'
IMAGE_RE = re.compile(r'^!\[(.+?)\]\((.+?)\)\s*$')
CAPTION_RE = re.compile(r'^(图|表) (\d+)-(\d+) (\S.*)$')
REF_RE = re.compile(r'(图|表) ?(\d+)-(\d+)')
HEADING_RE = re.compile(r'^(#{1,6}) (.+)$')
CHAPTER_RE = re.compile(r'^(\d+) ')
ORDER_NAME = {'bottom-up': '自下而上', 'top-down': '自上而下'}

# 成组的参数：(组名, 必须一起给的参数, 可选的参数)
GROUP_LIST = [
    ('照抄技术要求', ['--req-file', '--req-section', '--req-chapter'], []),
    ('对照层次框图', ['--layers-file', '--layers-id', '--layers-chapter'], ['--layers-order']),
    ('功能小节', ['--func-chapter', '--func-level'], []),
]


def fail(message):
    """参数或输入文件有误：打印说明，以退出码 2 结束。"""
    print(message, file=sys.stderr)
    sys.exit(2)


class ArgumentParser(argparse.ArgumentParser):
    """参数用错时只打印一句说明和看完整说明的办法，不打印很长的用法行。"""

    def error(self, message):
        """打印参数错误，以退出码 2 结束。"""
        fail(f'参数有误：{message}\n完整说明：python3 <技能目录>/scripts/check-doc.py -h')


def chapterNumber(value):
    """章号参数：正整数，保留为字符串。"""
    if not re.fullmatch(r'[1-9]\d*', value):
        raise argparse.ArgumentTypeError(f'章号写正整数，如 3，现在是 {value!r}')
    return value


def sectionNumber(value):
    """节号参数：如 3.2。"""
    if not re.fullmatch(r'\d+(\.\d+)*', value):
        raise argparse.ArgumentTypeError(f'节号写成 3.2 这样，现在是 {value!r}')
    return value


def headingLevel(value):
    """井号个数参数：1～6。"""
    if not re.fullmatch(r'[1-6]', value):
        raise argparse.ArgumentTypeError(f'井号个数写 1～6，现在是 {value!r}')
    return int(value)


def figureCount(value):
    """图数参数：0 或正整数。"""
    if not re.fullmatch(r'\d+', value):
        raise argparse.ArgumentTypeError(f'写 0 或正整数，现在是 {value!r}')
    return int(value)


def valueOf(args, flag):
    """按参数名取值，如 --req-file 取 args.req_file。"""
    return getattr(args, flag[2:].replace('-', '_'))


def parseArguments():
    """解析命令行参数，并核对成组的参数是否给全。

    Returns:
        argparse 的结果对象。
    """
    parser = ArgumentParser(prog='check-doc.py', description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter, allow_abbrev=False)
    parser.add_argument('doc', metavar='文档.md')
    parser.add_argument('--chapter-level', type=headingLevel, default=2, metavar='N')
    parser.add_argument('--req-file', metavar='文件')
    parser.add_argument('--req-section', type=sectionNumber, metavar='节号')
    parser.add_argument('--req-chapter', type=chapterNumber, metavar='章号')
    parser.add_argument('--layers-file', metavar='文件')
    parser.add_argument('--layers-id', metavar='图的id')
    parser.add_argument('--layers-chapter', type=chapterNumber, metavar='章号')
    parser.add_argument('--layers-order', choices=list(ORDER_NAME), metavar='bottom-up|top-down')
    parser.add_argument('--func-chapter', type=chapterNumber, metavar='章号')
    parser.add_argument('--func-level', type=headingLevel, metavar='N')
    parser.add_argument('--min-figures', type=figureCount, default=0, metavar='N')
    parser.add_argument('--no-generic-titles', action='store_true')
    parser.add_argument('--ui-prefix', default='ui-', metavar='前缀')
    parser.add_argument('--no-prototype-mark', action='store_true')
    parser.add_argument('--forbid', default='', metavar='词,词')
    args = parser.parse_args()
    for name, required_list, optional_list in GROUP_LIST:
        if all(valueOf(args, flag) is None for flag in required_list + optional_list):
            continue
        missing_list = [flag for flag in required_list if valueOf(args, flag) is None]
        if missing_list:
            parser.error(f'“{name}”的参数要一起给：{"、".join(required_list)}，现在缺 {"、".join(missing_list)}')
    if args.layers_file and args.func_chapter:
        parser.error('给了层次框图时，功能小节就是各功能框的小节；--func-chapter、--func-level 只在没给层次框图时用')
    if args.func_level is not None and args.func_level <= args.chapter_level:
        parser.error(f'--func-level {args.func_level} 要大于章标题的井号个数 --chapter-level {args.chapter_level}')
    if args.layers_file and args.chapter_level > 3:
        parser.error('功能框的标题比章标题多三个井号，对照层次框图时 --chapter-level 最大为 3')
    args.layers_order = args.layers_order or 'bottom-up'
    return args


def readText(path, what):
    """读一个文本文件；找不到时以退出码 2 结束。

    Args:
        path: 文件路径。
        what: 文件是什么，用于报错。

    Returns:
        文件内容。
    """
    file_path = Path(path)
    if not file_path.is_file():
        fail(f'找不到{what}：{path}')
    return file_path.read_text(encoding='utf-8')


def requirementBody(requirement_path, section):
    """取技术要求里某一节标题之下、下一个同级或更高级标题之前的正文。

    Args:
        requirement_path: 技术要求文件。
        section: 节号，如 3.2。

    Returns:
        去掉首尾空行的正文。
    """
    line_list = readText(requirement_path, '技术要求文件').split('\n')
    pattern = re.compile(rf'^(#+) *{re.escape(section)} ')
    start = next((i for i, line in enumerate(line_list) if pattern.match(line)), None)
    if start is None:
        fail(f'技术要求文件 {requirement_path} 里没有以“{section} ”开头的标题')
    level = len(pattern.match(line_list[start]).group(1))
    end = next((i for i in range(start + 1, len(line_list)) if (m := HEADING_RE.match(line_list[i])) and len(m.group(1)) <= level), len(line_list))
    return '\n'.join(line_list[start + 1:end]).strip('\n')


def firstDifference(actual, expected):
    """找出照抄的章与技术要求原文第一处不同，供报错时指给人看。

    Args:
        actual: 文档里这一章的正文。
        expected: 技术要求原文。

    Returns:
        说明第一处不同的一句话。
    """
    actual_list, expected_list = actual.split('\n'), expected.split('\n')
    for index in range(max(len(actual_list), len(expected_list))):
        actual_line = actual_list[index] if index < len(actual_list) else ''
        expected_line = expected_list[index] if index < len(expected_list) else ''
        if actual_line == expected_line:
            continue
        at = next((j for j in range(min(len(actual_line), len(expected_line))) if actual_line[j] != expected_line[j]), min(len(actual_line), len(expected_line)))
        cut = slice(max(0, at - 10), at + 20)
        return f'照抄部分的第 {index + 1} 行第 {at + 1} 个字起不同，本文“{actual_line[cut]}”，原文“{expected_line[cut]}”'
    return ''


def layerHeadingList(layers_path, diagram_id, chapter, chapter_level, order):
    """由层次框图的定义给出某一章应有的层、分区、功能框标题。

    Args:
        layers_path: 层次框图定义文件。
        diagram_id: 图的 id。
        chapter: 章号。
        chapter_level: 章标题的井号个数。
        order: bottom-up 或 top-down。

    Returns:
        [(井号个数, 标题文字, 是否功能框)]。不套分区框的一组框直接挂在层下。
    """
    try:
        data = json.loads(readText(layers_path, '层次框图定义'))
    except json.JSONDecodeError as error:
        fail(f'层次框图定义 {layers_path} 不是合法的 JSON：{error}')
    if not isinstance(data, dict) or not isinstance(data.get('diagrams'), list):
        fail(f'层次框图定义 {layers_path} 的最外层要有 diagrams 数组')
    id_list = [item.get('id') or f'diagram-{index + 1}' for index, item in enumerate(data['diagrams'])]
    if diagram_id not in id_list:
        fail(f'层次框图定义 {layers_path} 里没有 id 为 {diagram_id} 的图（有：{"、".join(id_list)}）')
    diagram = data['diagrams'][id_list.index(diagram_id)]
    layer_list = [item for item in diagram.get('layers', []) if 'name' in item]
    if order == 'bottom-up':
        layer_list.reverse()
    heading_list = []
    for layer_index, layer in enumerate(layer_list, start=1):
        heading_list.append((chapter_level + 1, f'{chapter}.{layer_index} {layer["name"]}', False))
        zone_index = 0
        for zone in layer.get('zones', []):
            if zone.get('name'):
                zone_index += 1
                heading_list.append((chapter_level + 2, f'{chapter}.{layer_index}.{zone_index} {zone["name"]}', False))
                for atom_index, atom in enumerate(zone['atoms'], start=1):
                    heading_list.append((chapter_level + 3, f'{chapter}.{layer_index}.{zone_index}.{atom_index} {atom}', True))
            else:
                for atom in zone['atoms']:
                    zone_index += 1
                    heading_list.append((chapter_level + 2, f'{chapter}.{layer_index}.{zone_index} {atom}', True))
    return heading_list


def chapterSpans(heading_list, line_count, chapter_level):
    """各章的范围：章标题所在行到下一个同级或更高级标题之前。

    Args:
        heading_list: [(行号, 井号个数, 标题文字)]。
        line_count: 文档行数。
        chapter_level: 章标题的井号个数。

    Returns:
        {章号: (章标题所在行, 结束行)}，结束行不属于这一章。
    """
    span_map = {}
    for position, (index, level, text) in enumerate(heading_list):
        match = CHAPTER_RE.match(text)
        if level != chapter_level or not match:
            continue
        end = next((i for i, other_level, _ in heading_list[position + 1:] if other_level <= chapter_level), line_count)
        span_map.setdefault(match.group(1), (index, end))
    return span_map


def countText(line_list):
    """数正文字数：去掉图片行与表格的分隔行，数非空白字符。

    Args:
        line_list: 若干行。

    Returns:
        字符数。
    """
    total = 0
    for line in line_list:
        if IMAGE_RE.match(line) or re.match(r'^\|[-| :]+\|$', line):
            continue
        total += len(re.sub(r'\s', '', line))
    return total


def figureTextList(node):
    """取图定义 JSON 中展示的文字字段，供检查禁用词。

    Args:
        node: JSON 节点。

    Returns:
        字符串列表。
    """
    text_list = []
    if isinstance(node, dict):
        for key, value in node.items():
            if key in FIGURE_TEXT_KEY_SET:
                if isinstance(value, str):
                    text_list.append(value)
                elif isinstance(value, list):
                    text_list.extend(item for item in value if isinstance(item, str))
            else:
                text_list.extend(figureTextList(value))
    elif isinstance(node, list):
        for item in node:
            text_list.extend(figureTextList(item))
    return text_list


def headingMark(level, text):
    """把标题写回 Markdown 的样子，如“##### 3.1.1.1 名称”。"""
    return f'{"#" * level} {text}'


def describeChecks(args, forbid_word_list):
    """本次各组查不查，打印在最前面，免得以为查了其实没查。

    Args:
        args: 命令行参数。
        forbid_word_list: 禁用词。

    Returns:
        各行说明。
    """
    line_list = ['本次检查：']
    if args.req_file:
        line_list.append(f'  照抄技术要求：第 {args.req_chapter} 章 ← {args.req_file} 的 {args.req_section} 节')
    else:
        line_list.append('  照抄技术要求：不查')
    if args.layers_file:
        line_list.append(f'  对照层次框图：第 {args.layers_chapter} 章 ← {args.layers_file} 的 {args.layers_id}，{ORDER_NAME[args.layers_order]}')
    else:
        line_list.append('  对照层次框图：不查')
    if args.layers_file or args.func_chapter:
        source = '层次框图的功能框' if args.layers_file else f'第 {args.func_chapter} 章的 {"#" * args.func_level} 标题'
        minimum = f'每节至少 {args.min_figures} 张图' if args.min_figures else '不查图数'
        generic = '不查通用分段标题' if args.no_generic_titles else '查通用分段标题'
        line_list.append(f'  功能小节：取{source}；{minimum}；{generic}')
    else:
        line_list.append('  功能小节：不分（没给层次框图，也没给 --func-chapter、--func-level）')
    mark = '不要求“（原型）”' if args.no_prototype_mark else '图名须以“（原型）”结尾'
    line_list.append(f'  界面截图：文件名以 {args.ui_prefix} 开头，{mark}')
    line_list.append(f'  禁用词：{"、".join(forbid_word_list)}')
    return line_list


def main():
    """读文档，逐项检查并打印。"""
    args = parseArguments()
    doc_path = Path(args.doc)
    line_list = readText(args.doc, '文档').split('\n')
    # 先读齐技术要求与层次框图：找不到或读不懂时只报这一句就结束
    expected_body = requirementBody(args.req_file, args.req_section) if args.req_file else None
    if args.layers_file:
        other_order = 'top-down' if args.layers_order == 'bottom-up' else 'bottom-up'
        expected_list = layerHeadingList(args.layers_file, args.layers_id, args.layers_chapter, args.chapter_level, args.layers_order)
        other_list = layerHeadingList(args.layers_file, args.layers_id, args.layers_chapter, args.chapter_level, other_order)
    problem_list = []
    forbid_word_list = FORBID_WORD_LIST + [word.strip() for word in re.split(r'[,，]', args.forbid) if word.strip()]
    print('\n'.join(describeChecks(args, forbid_word_list)))

    heading_list = [(i, len(m.group(1)), m.group(2).rstrip()) for i, line in enumerate(line_list) if (m := HEADING_RE.match(line))]
    span_map = chapterSpans(heading_list, len(line_list), args.chapter_level)

    def chapterHeading(chapter):
        return headingMark(args.chapter_level, f'{chapter} ……')

    # 照抄技术要求：这一章是原文，后面的写法、表注与英文词都跳过它
    copy_span = None
    if args.req_file:
        copy_span = span_map.get(args.req_chapter)
        if copy_span is None:
            problem_list.append(f'没有第 {args.req_chapter} 章的章标题（{chapterHeading(args.req_chapter)}），无从核对照抄的技术要求')
        else:
            body = '\n'.join(line_list[copy_span[0] + 1:copy_span[1]]).strip('\n')
            if body != expected_body:
                problem_list.append(f'第 {args.req_chapter} 章与技术要求 {args.req_section} 节不是逐字相同：{firstDifference(body, expected_body)}')

    def inCopy(index):
        return copy_span is not None and copy_span[0] < index < copy_span[1]

    # 对照层次框图；功能小节取功能框，或按参数指定的章与井号个数
    func_list = None
    if args.layers_file:
        span = span_map.get(args.layers_chapter)
        func_list = []
        if span is None:
            problem_list.append(f'没有第 {args.layers_chapter} 章的章标题（{chapterHeading(args.layers_chapter)}），无从对照层次框图')
        else:
            actual_list = [
                (level, text) for i, level, text in heading_list
                if span[0] < i < span[1] and args.chapter_level < level <= args.chapter_level + 3 and text.startswith(f'{args.layers_chapter}.')
            ]
            expected_pair_list = [(level, text) for level, text, _ in expected_list]
            if actual_list != expected_pair_list and actual_list == [(level, text) for level, text, _ in other_list]:
                # 层的次序整个反了：只说这一句，功能小节按实际的次序取
                problem_list.append(
                    f'第 {args.layers_chapter} 章的标题与层次框图 {args.layers_id} 对得上，但层是{ORDER_NAME[other_order]}写的，'
                    f'不是 --layers-order 要的{ORDER_NAME[args.layers_order]}：核对是文档写反了还是参数给错了'
                )
                expected_list = other_list
            elif actual_list != expected_pair_list:
                missing_list = [headingMark(*item) for item in expected_pair_list if item not in actual_list]
                extra_list = [headingMark(*item) for item in actual_list if item not in expected_pair_list]
                detail_list = (['缺 ' + '、'.join(missing_list)] if missing_list else []) + (['多 ' + '、'.join(extra_list)] if extra_list else [])
                detail = '；'.join(detail_list) or '标题都在，次序不同'
                problem_list.append(f'第 {args.layers_chapter} 章的标题与层次框图 {args.layers_id}（{ORDER_NAME[args.layers_order]}）不一致：{detail}')
            atom_set = {(level, text) for level, text, is_atom in expected_list if is_atom}
            func_list = [(i, level, text) for i, level, text in heading_list if span[0] < i < span[1] and (level, text) in atom_set]
    elif args.func_chapter:
        span = span_map.get(args.func_chapter)
        func_list = []
        if span is None:
            problem_list.append(f'没有第 {args.func_chapter} 章的章标题（{chapterHeading(args.func_chapter)}），找不到功能小节')
        else:
            func_list = [(i, level, text) for i, level, text in heading_list if span[0] < i < span[1] and level == args.func_level and text.startswith(f'{args.func_chapter}.')]

    # 写法与用词
    for i, line in enumerate(line_list):
        if inCopy(i):
            continue
        if '**' in line or '__' in line:
            problem_list.append(f'第 {i + 1} 行有加粗')
        if '`' in line:
            problem_list.append(f'第 {i + 1} 行有代码块或行内代码')
        for word in forbid_word_list:
            if word in line:
                problem_list.append(f'第 {i + 1} 行出现“{word}”：{line.strip()[:40]}')

    # 图与表
    caption_map = {'图': {}, '表': {}}
    figure_dir = doc_path.parent
    for i, line in enumerate(line_list):
        image = IMAGE_RE.match(line)
        if image:
            alt, target = image.group(1), image.group(2)
            caption = line_list[i + 1].strip() if i + 1 < len(line_list) else ''
            number = CAPTION_RE.match(caption)
            if caption != alt or not number:
                problem_list.append(f'第 {i + 1} 行的图：下一行不是与替代文字相同的图注')
                continue
            label = f'图 {number.group(2)}-{number.group(3)}'
            caption_map['图'][label] = i
            image_path = figure_dir / target
            if not image_path.exists():
                problem_list.append(f'{label}：图片文件不存在 {target}')
            if Path(target).name.startswith(args.ui_prefix):
                if not args.no_prototype_mark and not alt.endswith(PROTOTYPE_MARK):
                    problem_list.append(f'{label}：界面截图的图名没有以“{PROTOTYPE_MARK}”结尾')
            elif not image_path.with_suffix('.html').exists():
                problem_list.append(f'{label}：没有同名的 .html 图源 {Path(target).with_suffix(".html")}')
            json_path = image_path.with_suffix('.json')
            if not Path(target).name.startswith(args.ui_prefix) and json_path.is_file():
                try:
                    figure_text = '\n'.join(figureTextList(json.loads(json_path.read_text(encoding='utf-8'))))
                    for word in forbid_word_list:
                        if word in figure_text:
                            problem_list.append(f'{label}（{Path(target).with_suffix(".json")}）：图中出现“{word}”')
                except json.JSONDecodeError as error:
                    problem_list.append(f'{label}（{Path(target).with_suffix(".json")}）：不是合法的 JSON：{error}')
            before = ''.join(line_list[max(0, i - 4):i]).replace(' ', '')
            if f'{label.replace(" ", "")}所示' not in before:
                problem_list.append(f'{label}：图前没有引出句（……如{label} 所示。）')
            after_list = [text for text in line_list[i + 2:i + 5] if text.strip()]
            if not after_list or not after_list[0].startswith(f'{label} 中') and not after_list[0].startswith(f'{label}中'):
                problem_list.append(f'{label}：图注后没有以“{label} 中，”开头的图后说明')
            continue
        number = CAPTION_RE.match(line)
        following = next((text for text in line_list[i + 1:i + 4] if text.strip()), '')
        if number and number.group(1) == '表' and following.startswith('|'):
            label = f'表 {number.group(2)}-{number.group(3)}'
            caption_map['表'][label] = i
            before = '\n'.join(line_list[:i])
            if label not in before and label.replace(' ', '') not in before:
                problem_list.append(f'{label}：出表之前正文没有引用它')
    for i, line in enumerate(line_list):
        if line.startswith('|') and (i == 0 or not line_list[i - 1].startswith('|')) and not inCopy(i):
            above = [text for text in line_list[max(0, i - 3):i] if text.strip()]
            if not above or not CAPTION_RE.match(above[-1]) or not above[-1].startswith('表'):
                problem_list.append(f'第 {i + 1} 行的表格上方没有表注')

    # 编号连续与引用
    for kind in ('图', '表'):
        by_chapter = {}
        for label in caption_map[kind]:
            chapter, number = re.match(rf'{kind} (\d+)-(\d+)', label).groups()
            by_chapter.setdefault(chapter, []).append(int(number))
        for chapter, number_list in by_chapter.items():
            if number_list != list(range(1, len(number_list) + 1)):
                problem_list.append(f'第 {chapter} 章的{kind}号不连续或次序不对：{number_list}')
    text = '\n'.join(line_list)
    for match in REF_RE.finditer(text):
        label = f'{match.group(1)} {match.group(2)}-{match.group(3)}'
        if label not in caption_map[match.group(1)]:
            problem_list.append(f'引用了不存在的{label}')

    # 功能小节
    if func_list is not None:
        print('功能小节：字数 / 图数 / 分段')
        for start, level, title in func_list:
            end = next((i for i, other_level, _ in heading_list if i > start and other_level <= level), len(line_list))
            section_line_list = line_list[start + 1:end]
            figure_count = sum(1 for line in section_line_list if IMAGE_RE.match(line))
            block_list = [m.group(2).rstrip() for line in section_line_list if (m := HEADING_RE.match(line))]
            print(f'  {title}：{countText(section_line_list)} 字 / {figure_count} 图 / {"、".join(block_list) or "无分段"}')
            if figure_count < args.min_figures:
                problem_list.append(f'{title}：只有 {figure_count} 张图，少于 {args.min_figures} 张')
            generic_list = [name for name in block_list if re.sub(r'^[\d.]+\s*', '', name) in GENERIC_BLOCK_TITLE_LIST]
            if generic_list and not args.no_generic_titles:
                problem_list.append(f'{title}：用了通用的分段标题 {"、".join(generic_list)}，内容应并进概述、图后说明或正文')

    figure_total, table_total = len(caption_map['图']), len(caption_map['表'])
    ui_total = sum(1 for line in line_list if (m := IMAGE_RE.match(line)) and Path(m.group(2)).name.startswith(args.ui_prefix))
    char_total = countText(line_list)
    func_note = f'，功能小节 {len(func_list)} 个' if func_list is not None else ''
    print(f'全文：{char_total} 字，图 {figure_total} 张（其中界面截图 {ui_total} 张），表 {table_total} 张{func_note}')
    print(f'粗估页数：约 {round(char_total / 750 + figure_total * 0.42 + table_total * 0.25)} 页（按每页 750 字、每张图约 0.42 页、每张表约 0.25 页估）')

    english_word_set = set()
    for i, line in enumerate(line_list):
        if inCopy(i) or IMAGE_RE.match(line):
            continue
        english_word_set.update(re.findall(r'[A-Za-z][A-Za-z0-9+.#-]*', line))
    print('正文里的英文词（逐个过目）：' + ('、'.join(sorted(english_word_set)) or '无'))

    if problem_list:
        print(f'问题 {len(problem_list)} 处：')
        for problem in problem_list:
            print('  ' + problem)
        sys.exit(1)
    print('检查：没有问题')


if __name__ == '__main__':
    main()
