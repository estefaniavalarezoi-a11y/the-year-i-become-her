"""Remove Estefi's personal starting data from the public app build. Her own universe lives in her cloud row."""
import re, sys

def cut_literal(s, start_marker, open_ch, close_ch, replacement):
    i = s.index(start_marker) + len(start_marker) - 1
    assert s[i] == open_ch, (start_marker, s[i])
    depth, j, q = 0, i, None
    while True:
        c = s[j]
        if q:
            if c == '\\': j += 2; continue
            if c == q: q = None
        elif c in '\'"`': q = c
        elif c == open_ch: depth += 1
        elif c == close_ch:
            depth -= 1
            if depth == 0: break
        j += 1
    return s[:i] + replacement + s[j + 1:]

def scrub(s):
    s = cut_literal(s, 'const PHOTO0={', '{', '}', '{}')
    s = cut_literal(s, 'const DREAMS0=[', '[', ']', '[]')
    s = cut_literal(s, 'const HABITS0=[', '[', ']', '[]')
    s = cut_literal(s, 'const AFF0=[', '[', ']', '[]')
    s = cut_literal(s, 'if(!S.seasons)S.seasons=[', '[', ']', '[]')
    s = cut_literal(s, 'if(!S.keys)S.keys=[', '[', ']', '[]')
    s = cut_literal(s, 'if(!S.nums)S.nums=[', '[', ']', '[]')
    s = cut_literal(s, 'function dbDefault(){let z=1;const I=o=>({id:\'b\'+uid(),z:z++,r:0,...o});return[', '[', ']', '[]')
    rep = [
        ("if(S.cover.name===undefined)S.cover.name='Estefi';", "if(S.cover.name===undefined)S.cover.name='';"),
        ("g7.title==='Paris with Daniel'", "g7.title==='\\u0000'"),
        ("g14.title==='Spain with Daniel'", "g14.title==='\\u0000'"),
        ("love:'Daniel laughs at something I said,", "love:'the person I love laughs at something I said,"),
        ("love:'Daniel se ríe de algo que dije,", "love:'la persona que amo se ríe de algo que dije,"),
        ('<b id="meName">Estefi</b>', '<b id="meName"></b>'),
        ("Si la Estefi de antes me viera,", "Si mi yo de antes me viera,"),
        ('data-act="reset" style="justify-self:start">Reset to my starting vision</button>', 'data-act="reset" style="justify-self:start">Start over with an empty universe</button>'),
        ("ask('Reset everything to your starting 2027 vision? Your changes in this browser will be lost.')", "ask('Start over with an empty universe? Everything you have now will be erased. Download your universe first if you want to keep it.')"),
    ]
    for a, b in rep:
        assert s.count(a) == 1, a
        s = s.replace(a, b)
    return s

PRIVATE = ['Daniel', 'wedding', 'Guayaquil', 'Ecuador', 'valarezo', 'Valarezo', 'gmail', 'Estefi', 'Punta Cana', 'Tribeca', 'Deprati', 'rosary', 'Jesus', 'polas', 'data:image/jpeg;base64', '7000']

def check(s):
    return {w: s.count(w) for w in PRIVATE if w in s}

if __name__ == '__main__':
    s = open(sys.argv[1], encoding='utf-8').read()
    out = scrub(s)
    open(sys.argv[2], 'w', encoding='utf-8').write(out)
    print('left:', check(out), 'size', len(s), '->', len(out))
