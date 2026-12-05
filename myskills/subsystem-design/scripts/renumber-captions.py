"""按出现顺序把文档里的图号、表号在各章内连续重编，并同步正文引用与图片的替代文字。

图注是图片行下一行单独的“图 X-Y 名称”，表注是表格上方单独的“表 X-Y 名称”。
重编在一次替换中完成，旧号到新号不会连环替换。
图注或表注重号、正文引用了不存在的图号或表号时，列出问题，不改文件，以退出码 1 结束。
直接改写给定的文档；在任何目录下运行都行。

用法：python3 <技能目录>/scripts/renumber-captions.py <文档.md>
"""
import re
import sys
from pathlib import Path

CAPTION_RE = re.compile(r'^(图|表) (\d+)-(\d+) \S')
REF_RE = re.compile(r'(图|表) ?(\d+)-(\d+)')


def isCaption(line_list, index, kind):
    """判断一行是不是图注或表注，而不是以图号、表号开头的正文。

    Args:
        line_list: 文档的各行。
        index: 这一行的下标。
        kind: “图”或“表”。

    Returns:
        图注须紧跟在图片行之后；表注下面第一个非空行须是表格。
    """
    if kind == '图':
        return index > 0 and line_list[index - 1].startswith('![')
    following = next((text for text in line_list[index + 1:index + 4] if text.strip()), '')
    return following.startswith('|')


def buildMapping(line_list):
    """按图注、表注出现的顺序给出旧号到新号的对应。

    Args:
        line_list: 文档的各行。

    Returns:
        (对应表, 重号清单)。对应表按“图”“表”分开，键是“章-序号”。
    """
    mapping = {'图': {}, '表': {}}
    counter = {'图': {}, '表': {}}
    duplicate_list = []
    for index, line in enumerate(line_list):
        match = CAPTION_RE.match(line)
        if not match or not isCaption(line_list, index, match.group(1)):
            continue
        kind, chapter, number = match.group(1), match.group(2), match.group(3)
        old_key = f'{chapter}-{number}'
        if old_key in mapping[kind]:
            duplicate_list.append(f'{kind} {old_key}')
            continue
        counter[kind][chapter] = counter[kind].get(chapter, 0) + 1
        mapping[kind][old_key] = f'{chapter}-{counter[kind][chapter]}'
    return mapping, duplicate_list


def main():
    """读文档、重编、写回。"""
    if len(sys.argv) != 2:
        print('用法：python3 <技能目录>/scripts/renumber-captions.py <文档.md>')
        sys.exit(2)
    path = Path(sys.argv[1])
    text = path.read_text(encoding='utf-8')
    mapping, duplicate_list = buildMapping(text.split('\n'))
    dangling_list = []

    def replace(match):
        kind, old_key = match.group(1), f'{match.group(2)}-{match.group(3)}'
        new_key = mapping[kind].get(old_key)
        if new_key is None:
            dangling_list.append(match.group(0))
            return match.group(0)
        return f'{kind} {new_key}'

    new_text = REF_RE.sub(replace, text)
    if duplicate_list:
        print('重号的图注或表注：' + '、'.join(duplicate_list))
    if dangling_list:
        print('引用了不存在的图号或表号：' + '、'.join(sorted(set(dangling_list))))
    if duplicate_list or dangling_list:
        print('未修改文件')
        sys.exit(1)
    path.write_text(new_text, encoding='utf-8')
    changed = sum(1 for kind in mapping for old, new in mapping[kind].items() if old != new)
    print(f'图 {len(mapping["图"])} 个、表 {len(mapping["表"])} 个，改号 {changed} 个')


if __name__ == '__main__':
    main()
