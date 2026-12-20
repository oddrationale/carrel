import re, sys
src = open('build.py').read()
exec(src[src.index('FONTS ='):src.index('BASE_CSS')])
EXTRA = {
 'DOWN': '<path d="M6 9.5l6 6 6-6"></path>',
 'MOON': '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"></path>',
 'LIST': '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"></path>',
 'SEND': '<path d="M12 19V5M6 11l6-6 6 6"></path>',
 'DL': '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"></path>',
 'SPARK': '<path d="M10.5 3.5l1.7 4.8 4.8 1.7-4.8 1.7-1.7 4.8-1.7-4.8L4 10l4.8-1.7z"></path><path d="M18 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"></path>',
 'INFO': '<circle cx="12" cy="12" r="9"></circle><path d="M12 11v5M12 8h.01"></path>',
 'DLOFF': '<path d="M12 4v8M8.5 8.5L12 12l3.5-3.5M5 20h14M4 4l16 16"></path>',
 'DLDONE': '<circle cx="12" cy="12" r="9"></circle><path d="M12 7.5v8M8.5 12l3.5 3.5 3.5-3.5"></path>',
 'FILE': '<path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"></path><path d="M14 3v5h5"></path>',
 'BARS': '<path d="M6 18V11M10 18V6M14 18v-9M18 18v-5"></path>',
 'SERVER': '<rect x="4" y="4" width="16" height="7" rx="2"></rect><rect x="4" y="13" width="16" height="7" rx="2"></rect><path d="M8 7.5h.01M8 16.5h.01"></path>',
 'CLOUD': '<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.8 8.5 4.5 4.5 0 0 1 17 18z"></path>',
 'CHECKC': '<circle cx="12" cy="12" r="9"></circle><path d="M8.5 12.5l2.5 2.5 4.5-5"></path>',
 'PAUSEC': '<circle cx="12" cy="12" r="9"></circle><path d="M10 9v6M14 9v6"></path>',
 'REPLAY30': '<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5"></path><path d="M4.5 3.5V8H9"></path><text x="12" y="15.2" text-anchor="middle" font-size="7.5" font-weight="700" stroke="none" fill="currentColor" font-family="Instrument Sans, Roboto, sans-serif">30</text>',
 'FWD30': '<path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5"></path><path d="M19.5 3.5V8H15"></path><text x="12" y="15.2" text-anchor="middle" font-size="7.5" font-weight="700" stroke="none" fill="currentColor" font-family="Instrument Sans, Roboto, sans-serif">30</text>',
 'OPENBOOK': '<path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z"></path><path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z"></path>',
 'LIB': '<path d="M16 6l4 14"></path><path d="M12 6v14"></path><path d="M8 8v12"></path><path d="M4 4v16"></path>',
 'UNDO': '<path d="M9 14L4 9l5-5"></path><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"></path>',
 'DLFILL': '<circle cx="12" cy="12" r="10" fill="currentColor" stroke="none"></circle><path d="M12 7v8.5M8.5 12l3.5 3.5 3.5-3.5" stroke="var(--bg)"></path>',
 'STOP': '<rect x="6" y="6" width="12" height="12" rx="2"></rect>',
 'SKIPPREV': '<path d="M18 19L8 12l10-7z"></path><path d="M6 5v14"></path>',
 'SKIPNEXT': '<path d="M6 5l10 7-10 7z"></path><path d="M18 5v14"></path>',
 'GEAR2': '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"></path><circle cx="12" cy="12" r="3"></circle>'
}
g = globals()
def rep(m):
    kind, name, size = m.group(1), m.group(2), int(m.group(3))
    if kind == 'svg': return svg(EXTRA.get(name) or g[name], size)
    return icon(name, size)
t = open('proto_template.html').read()
t = re.sub(r'\[\[(svg|icon):([A-Za-z0-9]+):(\d+)\]\]', rep, t)
assert '[[' not in t.replace('[[LOGIC]]','')
t = t.replace('[[LOGIC]]', open('proto_logic.js').read().rstrip())
open(sys.argv[1], 'w').write(t)
print(len(t))
