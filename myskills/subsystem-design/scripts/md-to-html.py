"""把分系统设计文档的 Markdown 转成按 A4、小四号字、1.5 倍行距排版的 HTML，用来打印成 PDF 实测页数。

图片的相对路径按文档所在目录解析，页面里写成绝对路径，所以输出的 HTML 放在哪里都能显示图。图片须为 PNG。
图按版心宽度排：宽度不超过 620，也不超过原图的一半（截图是 2 倍像素密度），排版高度不超过 850，保证一张图排得进一页。
图片行下一行的“图 X-Y 名称”排成居中的图注；表格上方的“表 X-Y 名称”排成居中的表注。
输出的 HTML 放在系统临时目录，不要放进文档目录；再用 html-to-pdf.mjs 打印成 PDF、报出页数。

用法：python3 <技能目录>/scripts/md-to-html.py <文档.md> <输出.html>

依赖 Python 的 markdown 库，没有时先运行 python3 -m pip install markdown。在任何目录下运行都行。
参数不对、找不到文档或图片、图片不是 PNG、缺 markdown 库时以退出码 2 结束。
"""
import re
import struct
import sys
import urllib.parse
from pathlib import Path


def fail(message):
    """输入或环境有误：打印说明，以退出码 2 结束。"""
    print(message, file=sys.stderr)
    sys.exit(2)


try:
    import markdown
except ImportError:
    fail('缺少 Python 的 markdown 库：先运行 python3 -m pip install markdown')

PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'

STYLE = '''
@page { size: A4; margin: 2.54cm 2.8cm; }
body { font-family: "Songti SC", "SimSun", serif; font-size: 12pt; line-height: 1.5; }
h1 { font-size: 18pt; text-align: center; } h2 { font-size: 16pt; } h3 { font-size: 14pt; } h4 { font-size: 13pt; } h5 { font-size: 12pt; } h6 { font-size: 12pt; }
h1,h2,h3,h4,h5,h6 { font-family: "Heiti SC", "SimHei", sans-serif; margin: 0.8em 0 0.4em; }
p { margin: 0.35em 0; text-align: justify; text-indent: 2em; }
li p, td p, th p { text-indent: 0; } li { margin: 0.15em 0; }
p.fig { text-align: center; text-indent: 0; margin: 0.6em 0 0.1em; page-break-inside: avoid; }
p.cap { text-align: center; text-indent: 0; font-size: 10.5pt; font-family: "Heiti SC", sans-serif; margin: 0.2em 0 0.6em; page-break-before: avoid; }
table { border-collapse: collapse; width: 100%; font-size: 10.5pt; margin: 0.3em 0 0.8em; }
th, td { border: 1px solid #000; padding: 3px 5px; vertical-align: top; }
'''


def placedWidth(path):
    """算出图在版心里的排版宽度：不超过 620，也不超过原图的一半，并且排版高度不超过 850（一页排得下）。"""
    with open(path, 'rb') as handle:
        head = handle.read(24)
    if head[:8] != PNG_SIGNATURE:
        fail(f'只支持 PNG 图片：{path}')
    pixel_width, pixel_height = struct.unpack('>II', head[16:24])
    width = min(620, round(pixel_width / 2))
    if width * pixel_height / pixel_width > 850:
        width = round(850 * pixel_width / pixel_height)
    return width


def main():
    """逐行处理图片行、图注、表注，其余交给 markdown 库。"""
    if len(sys.argv) != 3:
        fail('用法：python3 <技能目录>/scripts/md-to-html.py <文档.md> <输出.html>')
    doc_path = Path(sys.argv[1]).resolve()
    if not doc_path.is_file():
        fail(f'找不到文档：{sys.argv[1]}')
    line_list = doc_path.read_text(encoding='utf-8').split('\n')
    block_list = []
    buffer_list = []

    def flush():
        if buffer_list:
            block_list.append(markdown.markdown('\n'.join(buffer_list), extensions=['tables']))
            buffer_list.clear()

    index = 0
    while index < len(line_list):
        line = line_list[index]
        image = re.match(r'^!\[(.+?)\]\((.+?)\)\s*$', line)
        if image:
            flush()
            image_path = (doc_path.parent / image.group(2)).resolve()
            if not image_path.is_file():
                fail(f'找不到图片：{image.group(2)}（按文档所在目录解析为 {image_path}）')
            width = placedWidth(image_path)
            source = 'file://' + urllib.parse.quote(str(image_path))
            block_list.append(f'<p class="fig"><img src="{source}" style="width:{width}px"></p>')
            if index + 1 < len(line_list) and re.match(r'^图 \d+-\d+ ', line_list[index + 1]):
                block_list.append(f'<p class="cap">{line_list[index + 1]}</p>')
                index += 1
        elif re.match(r'^表 \d+-\d+ \S', line) and any(text.startswith('|') for text in line_list[index + 1:index + 3]):
            flush()
            block_list.append(f'<p class="cap">{line}</p>')
        else:
            buffer_list.append(line)
        index += 1
    flush()
    html = f'<!doctype html><html><head><meta charset="utf-8"><style>{STYLE}</style></head><body>' + '\n'.join(block_list) + '</body></html>'
    Path(sys.argv[2]).write_text(html, encoding='utf-8')


if __name__ == '__main__':
    main()
