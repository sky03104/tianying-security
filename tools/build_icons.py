#!/usr/bin/env python3
"""天鷹保全 · 圖示字型精簡版產生器（2026-12-13 效能健檢 P1）

原本每支工具都從 CDN 載整套 Tabler 圖示（5,700+ 個、約 842KB），全站其實只用了一百多個。
這支腳本掃描所有頁面用到的 `ti-xxx`，從 Tabler 原始字型切出只含這些圖示的 woff2，
並產生 ty_icons.css，所有頁面改引用同一份（自己託管、共用快取）。

▶ 什麼時候要重跑：新增了沒用過的圖示（畫面上圖示變空白就是這個原因）。
   先跑檢查：python3 tools/build_icons.py --check   （有缺就列出來、exit 1）
▶ 重跑方法（需要網路裝套件）：
   pip install fonttools brotli
   npm pack @tabler/icons-webfont@3.58.0 && tar xzf tabler-icons-webfont-3.58.0.tgz
   python3 tools/build_icons.py <解開的 package 資料夾路徑>
"""
import glob, hashlib, os, re, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TABLER_VERSION = '3.58.0'
# 舊版／寫錯的名稱 → 3.58 的對應圖示（這些名稱在 Tabler 裡不存在，原本畫面是空白）
ALIASES = {
    'ti-badge-check': 'ti-rosette-discount-check',
    'ti-calendar-day': 'ti-calendar-event',
}
# 程式動態組出來、靜態掃描抓不到的名稱（'ti-chevron-' + (展開?'up':'down') 這類）
EXTRA = ['ti-chevron-up', 'ti-chevron-down', 'ti-x', 'ti-check', 'ti-alert-circle']
# 不是圖示、只是剛好長得像的字串
IGNORE = {'ti-chevron'}


def pages():
    out = []
    for p in sorted(glob.glob(os.path.join(ROOT, '*.html'))):
        if os.path.basename(p) == 'brain_map.html':
            continue
        s = open(p, encoding='utf-8').read()
        if 'ty_icons.css' in s:
            out.append((p, s))
    return out


def used_names():
    names = set(EXTRA)
    for _, s in pages():
        names |= set(re.findall(r'\bti-[a-z0-9]+(?:-[a-z0-9]+)*', s))
    return sorted(n for n in names - IGNORE if n != 'ti-')


def css_names():
    p = os.path.join(ROOT, 'ty_icons.css')
    if not os.path.exists(p):
        return set()
    return set(re.findall(r'\.(ti-[a-z0-9-]+):before', open(p, encoding='utf-8').read()))


def check():
    have = css_names()
    missing = [n for n in used_names() if n not in have]
    if missing:
        print('❌ 以下圖示不在 ty_icons.css（畫面會空白），請重跑本腳本：')
        for n in missing:
            print('   ', n)
        sys.exit(1)
    print('✅ 全部 %d 個圖示都已收錄' % len(used_names()))


def build(pkg):
    css_src = open(os.path.join(pkg, 'dist', 'tabler-icons.css'), encoding='utf-8').read()
    code = dict(re.findall(r'\.(ti-[a-z0-9-]+):before\s*\{\s*content:\s*"\\([0-9a-f]+)"', css_src))
    want = used_names()
    rules, cps, unknown = [], set(), []
    for n in want:
        src = ALIASES.get(n, n)
        if src not in code:
            unknown.append(n)
            continue
        cps.add(code[src])
        rules.append('.%s:before{content:"\\%s"}' % (n, code[src]))
    if unknown:
        print('⚠️ Tabler %s 沒有這些圖示，請改名或加進 ALIASES：%s' % (TABLER_VERSION, ', '.join(unknown)))
        sys.exit(1)
    out_font = os.path.join(ROOT, 'fonts', 'ty-icons.woff2')
    subprocess.check_call([
        'pyftsubset', os.path.join(pkg, 'dist', 'fonts', 'tabler-icons.ttf'),
        '--unicodes=' + ','.join('U+' + c for c in sorted(cps)),
        '--flavor=woff2', '--output-file=' + out_font,
        '--no-hinting', '--desubroutinize', '--layout-features=', '--name-IDs=',
    ])
    ver = hashlib.md5(open(out_font, 'rb').read()).hexdigest()[:8]  # 內容變才換網址，避免舊快取
    head = ('/* 天鷹保全 · 圖示精簡版（Tabler Icons %s，MIT 授權 https://tabler.io）\n'
            '   由 tools/build_icons.py 自動產生，請勿手改；只收錄全站用到的 %d 個圖示。\n'
            '   新增圖示後畫面空白 → 重跑 tools/build_icons.py */\n') % (TABLER_VERSION, len(rules))
    css = head + (
        '@font-face{font-family:"tabler-icons";font-style:normal;font-weight:400;font-display:block;'
        'src:url("fonts/ty-icons.woff2?v=%s") format("woff2")}\n'
        '.ti{font-family:"tabler-icons"!important;speak:none;font-style:normal;font-weight:normal;'
        'font-variant:normal;text-transform:none;line-height:1;-webkit-font-smoothing:antialiased;'
        '-moz-osx-font-smoothing:grayscale}\n') % ver + '\n'.join(rules) + '\n'
    open(os.path.join(ROOT, 'ty_icons.css'), 'w', encoding='utf-8').write(css)
    print('✅ %d 個圖示 → fonts/ty-icons.woff2（%d bytes）＋ ty_icons.css' % (len(rules), os.path.getsize(out_font)))


if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--check':
        check()
    elif len(sys.argv) > 1:
        build(sys.argv[1])
    else:
        print(__doc__)
