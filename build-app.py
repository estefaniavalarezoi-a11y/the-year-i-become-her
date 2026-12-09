"""Make app.html from the prototype: same page, plus cloud sync and sign-in check."""
import sys
from scrub import scrub, check
src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding='utf-8').read()
gate = ('<link rel="manifest" href="/manifest.webmanifest">'
        '<script>if(!localStorage.getItem("tyibh-uid"))location.replace("/");</script>'
        '<script type="module" src="/src/sync.js"></script>')
s = s.replace('</head>', gate + '</head>', 1)
start = s.index('<footer>')
end = s.index('</footer>', start) + len('</footer>')
s = s[:start] + s[end:]
s = scrub(s)
left = check(s)
assert set(left) <= {'data:image/jpeg;base64', '7000'}, left  # water texture + sound frequencies only
open(dst, 'w', encoding='utf-8').write(s)
print('app.html written', len(s))
