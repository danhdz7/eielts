# Phân tích sẵn câu ví dụ cho màn "Học sâu từ vựng": vai trò từng phần câu, thì, vị trí của từ cần học,
# và 3 đáp án nhiễu đã chia đúng dạng. Xuất ra eielts/drill/dNN.json (chia 64 phần theo hash của từ).
import json, random, re, os, sys
import spacy
from lemminflect import getInflection

E = '/home/claude/eielts/'
W = json.load(open(E + 'words.json', encoding='utf-8'))
D = json.load(open(E + 'dict.json', encoding='utf-8'))
CE = json.load(open(E + 'cefr.json', encoding='utf-8'))
nlp = spacy.load('en_core_web_md')

def poskey(p):
    p = (p or '').lower()
    if p.startswith('adj'): return 'adj'
    if p.startswith('adv'): return 'adv'
    if p.startswith('verb') or 'phrasal' in p: return 'verb'
    if p.startswith('noun'): return 'noun'
    if p.startswith('prep'): return 'prep'
    if p.startswith('conj'): return 'conj'
    return 'phrase' if p == 'phrase' else 'other'

LV = {'A1': 1, 'A2': 2, 'B1': 3, 'B2': 4, 'C1': 5, 'C2': 6}
UNCOUNT = set('information advice equipment furniture luggage baggage news knowledge homework research money traffic weather music water rice bread milk coffee tea sugar salt air evidence progress work software hardware feedback'.split())

def h64(s):
    h = 5381
    for ch in s: h = ((h * 33) ^ ord(ch)) & 0xffffffff
    return h % 64

ROLE_OF_DEP = {'nsubj': 'S', 'nsubjpass': 'S', 'csubj': 'S', 'csubjpass': 'S', 'expl': 'S',
               'dobj': 'O', 'dative': 'O1', 'attr': 'C', 'acomp': 'C', 'oprd': 'C', 'xcomp': 'O', 'ccomp': 'O',
               'prep': 'A', 'agent': 'A', 'npadvmod': 'A', 'advmod': 'A', 'tmod': 'A', 'intj': 'A', 'dep': 'A', 'meta': 'A',
               'aux': 'V', 'auxpass': 'V', 'neg': 'V', 'prt': 'V',
               'advcl': 'SUB', 'mark': 'SUB', 'conj': 'CO', 'cc': 'CO', 'parataxis': 'CO', 'preconj': 'CO'}

def tense_code(root, toks):
    if root.pos_ not in ('VERB', 'AUX'): return ''
    aux = sorted([c for c in root.children if c.dep_ in ('aux', 'auxpass')], key=lambda t: t.i)
    pas = any(c.dep_ in ('auxpass', 'nsubjpass') for c in root.children)
    md = [a for a in aux if a.tag_ == 'MD']
    have = [a for a in aux if a.lemma_ == 'have']
    beprog = [a for a in aux if a.lemma_ == 'be' and a.dep_ == 'aux']
    fin = aux[0] if aux else root
    past = fin.tag_ == 'VBD'
    if md:
        m = md[0].lemma_.lower()
        if m in ('will', 'shall'):
            if have: c = 'TLHT'
            elif beprog and root.tag_ == 'VBG': c = 'TLTD'
            else: c = 'TLĐ'
        else:
            c = 'MODP' if have else 'MOD'
    elif have and root.tag_ == 'VBG': c = 'QKHTTD' if have[0].tag_ == 'VBD' else 'HTHTTD'
    elif have: c = 'QKHT' if have[0].tag_ == 'VBD' else 'HTHT'
    elif beprog and root.tag_ == 'VBG': c = 'QKTD' if past else 'HTTD'
    elif root.tag_ == 'VB' and not aux and not any(c.dep_ in ('nsubj', 'nsubjpass', 'expl') for c in root.children): c = 'IMP'
    else: c = 'QKĐ' if past or (pas and fin.tag_ == 'VBD') else 'HTĐ'
    if pas and c != 'IMP': c += '+BĐ'
    return c

def find_target(doc, word):
    wl = word.lower().strip()
    parts = wl.split()
    lem = [t.lemma_.lower() for t in nlp(wl)] if len(parts) > 0 else []
    toks = [t for t in doc]
    n = len(toks)
    # 1) khớp chữ y nguyên
    m = re.search(r'\b' + r'\s+'.join(re.escape(p) for p in parts) + r'\b', doc.text, re.I)
    if m:
        a, b = m.start(), m.end()
        ts = [t for t in toks if t.idx < b and t.idx + len(t.text) > a]
        if ts: return ts
    # 2) khớp theo gốc từ (went -> go, children -> child), cho phép chen 0-2 từ giữa cụm (wake me up)
    for i, t in enumerate(toks):
        if t.lemma_.lower() == lem[0] or t.text.lower() == parts[0]:
            got = [t]; j = i + 1; ok = True
            for k in range(1, len(lem)):
                found = False
                for jj in range(j, min(n, j + 3)):
                    if toks[jj].lemma_.lower() == lem[k] or toks[jj].text.lower() == parts[k]:
                        got.append(toks[jj]); j = jj + 1; found = True; break
                if not found: ok = False; break
            if ok: return got
    # 3) tiền tố (happiness ~ happy không tính; chỉ đuôi ngắn)
    m = re.search(r'\b(' + re.escape(parts[0]) + r'[a-z]{0,4})\b', doc.text, re.I)
    if m and len(parts) == 1:
        ts = [t for t in toks if t.idx == m.start()]
        if ts: return ts
    return None

def roles(doc):
    sent = list(doc.sents)[0]
    root = sent.root
    n = len(doc)
    R = [None] * n; G = [0] * n
    gid = 0
    for c in sorted(root.children, key=lambda t: t.i):
        r = ROLE_OF_DEP.get(c.dep_)
        if c.dep_ == 'punct' or r is None: continue
        gid += 1
        if r in ('V',):
            R[c.i] = 'V'; G[c.i] = 0; continue
        if c.dep_ == 'xcomp' and root.lemma_ == 'be': r = 'C'
        if c.dep_ == 'cc':
            nxt = [x for x in root.children if x.dep_ == 'conj' and x.i > c.i]
            if not nxt or nxt[0].pos_ not in ('VERB', 'AUX'): r = 'CO'
        for t in c.subtree:
            if t.dep_ == 'punct' and (t.i == c.left_edge.i or t.i == c.right_edge.i): continue
            R[t.i] = r; G[t.i] = gid
    R[root.i] = 'V'; G[root.i] = 0
    # câu hỏi: trợ động từ đứng trước chủ ngữ
    subj = [i for i in range(n) if R[i] == 'S']
    if subj:
        s0 = min(subj)
        for i in range(n):
            if R[i] == 'V' and i < s0 and doc[i].dep_ in ('aux', 'auxpass'): R[i] = 'AUX'
            elif R[i] == 'V' and i < s0 and doc[i].i == root.i and doc[i].pos_ == 'AUX' and doc.text.strip().endswith('?'): R[i] = 'AUX'
    if doc.text.strip().endswith('?') and doc[0].tag_ in ('WDT', 'WP', 'WRB', 'WP$'):
        for t in doc[0].subtree if doc[0].head.i != doc[0].i else [doc[0]]:
            if t.i <= doc[0].i + 1 and R[t.i] not in ('V', 'AUX', 'S'): R[t.i] = 'WH'
        R[0] = 'WH'
    spans = []
    cur = None
    for i in range(n):
        t = doc[i]
        if t.is_punct and (R[i] is None or i == n - 1):
            continue
        r = R[i]
        if r is None: continue
        if cur and cur[2] == r and cur[3] == G[i] and cur[4] == i - 1:
            cur[1] = t.idx + len(t.text); cur[4] = i
        elif cur and cur[2] == r and r == 'V' and cur[4] == i - 1:
            cur[1] = t.idx + len(t.text); cur[4] = i
        else:
            cur = [t.idx, t.idx + len(t.text), r, G[i], i]; spans.append(cur)
    out = []
    for a, b, r, g, _ in spans:
        txt = doc.text[a:b].rstrip(' ,')
        b = a + len(txt)
        out.append([a, b, r])
    imp = root.tag_ == 'VB' and not subj and root.i <= 1 and not doc.text.strip().endswith('?')
    return out, R, root, imp

def case_of(pk, ts, doc, R, root, imp):
    t = ts[0]
    if pk in ('phrase', 'other'):
        pk = {'VERB': 'verb', 'NOUN': 'noun', 'PROPN': 'noun', 'ADJ': 'adj', 'ADV': 'adv', 'ADP': 'prep', 'CCONJ': 'conj', 'SCONJ': 'conj'}.get(t.pos_, pk)
    # với cụm danh từ nhiều chữ thì lấy chữ cuối làm chữ chính
    if pk == 'noun' and len(ts) > 1: t = ts[-1]
    head = ''
    if pk == 'noun':
        d = t.dep_
        if d == 'conj': d = t.head.dep_
        c = {'nsubj': 'subj', 'nsubjpass': 'subj', 'csubj': 'subj', 'dobj': 'obj', 'dative': 'obj', 'pobj': 'prep', 'attr': 'comp', 'oprd': 'comp', 'compound': 'cmpd', 'appos': 'comp'}.get(d)
        if c == 'cmpd': head = t.head.text
        if not c:
            r = R[t.i] or ''
            c = {'S': 'subj', 'O': 'obj', 'O1': 'obj', 'C': 'comp'}.get(r, 'prep')
    elif pk == 'verb':
        ch = list(t.children)
        if imp and t.i == root.i: c = 'imp'
        elif any(x.tag_ == 'MD' for x in ch if x.dep_ in ('aux', 'auxpass')): c = 'modal'
        elif any(x.tag_ == 'TO' and x.dep_ == 'aux' for x in ch): c = 'toinf'
        elif any(x.dep_ == 'auxpass' for x in ch) and t.tag_ == 'VBN': c = 'pass'
        elif t.tag_ == 'VB' and t.head.lemma_ in ('let', 'make', 'help', 'see', 'hear', 'watch', 'have', 'feel') and t.head.i < t.i: c = 'bare'
        elif t.tag_ == 'VBG' and not any(x.lemma_ == 'be' and x.dep_ == 'aux' for x in ch): c = 'ing'
        else: c = 'main'
    elif pk == 'adj':
        if t.tag_ in ('JJR', 'JJS') or any(x.lower_ in ('more', 'most', 'less', 'least') for x in t.children) or any(x.lower_ == 'than' for x in doc[t.i + 1:t.i + 2]): c = 'cmp'
        elif t.dep_ == 'amod': c = 'attr'; head = t.head.text
        elif t.dep_ in ('acomp', 'attr') or (t.dep_ == 'ROOT'): c = 'pred'
        elif t.dep_ in ('oprd', 'ccomp', 'xcomp'): c = 'objc' if any(x.dep_ in ('dobj', 'nsubj') for x in t.head.children if x.i < t.i) and t.head.lemma_ in ('make', 'keep', 'find', 'leave', 'get', 'consider', 'call', 'paint') else 'pred'
        else: c = 'attr' if t.head.pos_ in ('NOUN', 'PROPN') else 'pred'
        if c == 'attr' and not head: head = t.head.text
    elif pk == 'adv':
        if t.i == 0 or (t.i == 1 and doc[0].is_punct): c = 'start'
        elif t.head.pos_ in ('ADJ', 'ADV'): c = 'deg'; head = t.head.text
        elif t.i < t.head.i: c = 'prev'
        else: c = 'post'
    elif pk == 'prep':
        ch = list(t.children)
        if any(x.dep_ == 'pcomp' and x.tag_ == 'VBG' for x in ch): c = 'ving'
        elif t.head.pos_ == 'ADJ': c = 'adj'; head = t.head.text
        elif t.head.pos_ == 'VERB' and (t.i - t.head.i) <= 2: c = 'verb'; head = t.head.text
        else: c = 'np'
    elif pk == 'conj':
        c = 'start' if t.i == 0 else 'mid'
    else:
        c = ''
    return pk, c, head

def inflect(word, tag, cap):
    parts = word.split(' '); h = parts[0]
    out = h
    if tag in ('VBD', 'VBZ', 'VBG', 'VBN', 'NNS', 'JJR', 'JJS'):
        f = getInflection(h, tag=tag)
        if f: out = f[0]
        elif tag in ('JJR', 'JJS'): out = ('more ' if tag == 'JJR' else 'most ') + h
    out = ' '.join([out] + parts[1:])
    if cap: out = out[:1].upper() + out[1:]
    return out

# nhóm từ theo loại để chọn đáp án nhiễu
BYPOS = {}
for w in W:
    BYPOS.setdefault(poskey(w['pos']), []).append(w)

def distractors(w, pk, tag, cap, prev_tok, used, rnd):
    tl = w['word'].lower()
    lvl = LV.get(CE.get(w['word']) or CE.get(tl) or 'B1', 3)
    nwords = len(w['word'].split())
    base = BYPOS.get(pk if pk in BYPOS else poskey(w['pos']), [])
    if nwords > 1: base = [x for x in base + BYPOS.get('phrase', []) + BYPOS.get(poskey(w['pos']), []) if len(x['word'].split()) > 1]
    pool = [x for x in base if x['word'].lower() != tl and x['vi'] != w['vi']
            and not x['word'].lower().startswith(tl[:4]) and x['word'].lower() not in used]
    def ok(x):
        xl = LV.get(CE.get(x['word']) or 'B1', 3)
        if abs(xl - lvl) > 1: return False
        if (len(x['word'].split()) > 1) != (nwords > 1): return False
        if tag == 'NNS' and x['word'].lower() in UNCOUNT: return False
        if prev_tok in ('a', 'an'):
            v = x['word'][0].lower() in 'aeiou'
            if (prev_tok == 'an') != v: return False
        return True
    same = [x for x in pool if x['topic'] == w['topic'] and ok(x)]
    other = [x for x in pool if ok(x)]
    rnd.shuffle(same); rnd.shuffle(other)
    pick = []
    for x in same + other:
        if len(pick) == 3: break
        if x['word'].lower() in [p.lower() for p in pick]: continue
        pick.append(x['word'])
    return [inflect(p, tag, cap) for p in pick]

def build(limit=None):
    shards = [dict() for _ in range(64)]
    items = W[:limit] if limit else W
    texts, meta = [], []
    for w in items:
        d = D.get(w['word'].lower()) or {}
        sents = [w['example']] + [e[0] for e in d.get('e', [])]
        for k, s in enumerate(sents):
            texts.append(s); meta.append((w, k))
    bad = 0; cnt = 0
    for doc, (w, k) in zip(nlp.pipe(texts, batch_size=256), meta):
        cnt += 1
        key = w['word'].lower()
        rec = {}
        try:
            sp, R, root, imp = roles(doc)
            rec['r'] = sp
            tc = tense_code(root, doc)
            if imp: tc = 'IMP'
            if doc.text.strip().endswith('?') and tc: tc += '+Q'
            rec['t'] = tc
            ts = find_target(doc, w['word'])
            if ts:
                a = ts[0].idx; b = ts[-1].idx + len(ts[-1].text)
                rec['g'] = [a, b]
                pk, c, head = case_of(poskey(w['pos']), ts, doc, R, root, imp)
                rec['k'] = pk; rec['c'] = c
                if head: rec['h'] = head
                rec['tg'] = ts[0].tag_
                prev = doc[ts[0].i - 1].lower_ if ts[0].i > 0 else ''
                cap = ts[0].i == 0
                tag = ts[0].tag_ if ts[0].tag_ in ('VBD', 'VBZ', 'VBG', 'VBN', 'NNS', 'JJR', 'JJS') else ''
                rnd = random.Random(key + str(k))
                used = shards[h64(key)].get(key, {}).get('_u', [])
                q = distractors(w, pk if pk in BYPOS else poskey(w['pos']), tag, cap, prev, set(u.lower() for u in used), rnd)
                if len(q) == 3: rec['q'] = q
            else:
                bad += 1
        except Exception as e:
            bad += 1
        ent = shards[h64(key)].setdefault(key, {'s': [None, None, None], '_u': []})
        ent['s'][k] = rec
        ent['_u'] += [x.lower() for x in rec.get('q', [])]
    os.makedirs(E + 'drill', exist_ok=True)
    tot = 0
    for i, sh in enumerate(shards):
        for v in sh.values(): v.pop('_u', None)
        js = json.dumps(sh, ensure_ascii=False, separators=(',', ':'))
        tot += len(js.encode())
        open(E + 'drill/d%02d.json' % i, 'w', encoding='utf-8').write(js)
    print('sentences', cnt, 'no target', bad, 'total KB', tot // 1024)

if __name__ == '__main__':
    build(int(sys.argv[1]) if len(sys.argv) > 1 else None)
