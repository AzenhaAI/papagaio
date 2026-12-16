#!/usr/bin/env python3
"""What a typed word means for the offline dictionary search.

    python3 scripts/build_query_lead.py

Writes ../papagaio_app/assets/packs/query_lead.json.gz, read by
lib/data/offline_dict.dart:
  ru    {form: lemma}  «воду» -> вода     (rudef pack form rows)
  en    {form: lemma}  "went" -> go       (endef pack form rows)
  pt    {form: lemma}  "ovos" -> ovo      (noun_forms_pt.mjs blocks)
  lead  {word: [Portuguese headwords]}    the answer a resident needs first

Why: the pack search ranks glosses by frequency, so "hello" opened with está,
«яйца» with a slang word and "ovos" with an idiom. `lead` is the deck's own
one-word translations plus the hand-written list below, which wins.
Run after build_lexicon_rudef.mjs, build_endef.mjs, build_explain_pt.mjs --app.
"""
import collections, glob, gzip, json, re, unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT.parent / 'papagaio_app/assets'
load = lambda p: json.loads(gzip.open(p).read())
ACC = re.compile('[̧̀́̂̃̈]')


def fold(s):
    """As OfflineDict.fold: Latin accents off, Russian letters kept."""
    out = []
    for ch in s.lower():
        out.append(ch if 'а' <= ch <= 'я' or ch == 'ё' else ACC.sub('', unicodedata.normalize('NFD', ch)))
    return re.sub("['’`´́]", '', ''.join(out)).strip()


HAND = {
    'en': '''hello=olá; hi=olá; bye=adeus,tchau; goodbye=adeus; thanks=obrigado,obrigada; please=por favor,faz favor;
sorry=desculpe,desculpa,lamento; yes=sim; no=não; not=não; cheap=barato; expensive=caro; toilet=casa de banho,sanita;
bathroom=casa de banho; egg=ovo; go=ir; come=vir; help=ajuda,ajudar; ticket=bilhete; receipt=recibo,fatura; bill=conta;
check=verificar,cheque; change=troco,mudar; open=aberto,abrir; closed=fechado; close=fechar,perto; exit=saída; entrance=entrada;
milk=leite; cheese=queijo; bread=pão; water=água; wine=vinho; beer=cerveja; coffee=café; tea=chá; fish=peixe; meat=carne;
chicken=frango,galinha; beef=vaca; pork=porco; ham=fiambre,presunto; rice=arroz; salt=sal; sugar=açúcar; butter=manteiga;
fruit=fruta; apple=maçã; orange=laranja; banana=banana; potato=batata; tomato=tomate; onion=cebola; garlic=alho; soup=sopa; salad=salada;
breakfast=pequeno-almoço; lunch=almoço; dinner=jantar; menu=ementa; spoon=colher; fork=garfo; knife=faca; plate=prato; glass=copo,vidro;
bus=autocarro; train=comboio; car=carro; taxi=táxi; plane=avião; boat=barco; ship=navio; airport=aeroporto; station=estação; stop=paragem,parar; street=rua;
road=estrada; left=esquerda; right=direita,certo; here=aqui; there=ali,lá; near=perto; far=longe; beach=praia; sea=mar; mountain=montanha; house=casa; home=casa;
room=quarto; key=chave; door=porta; window=janela; bed=cama; table=mesa; chair=cadeira; kitchen=cozinha; shop=loja; market=mercado; supermarket=supermercado;
pharmacy=farmácia; hospital=hospital; doctor=médico; medicine=medicamento,remédio; pain=dor; headache=dor de cabeça; fever=febre; police=polícia; bank=banco; money=dinheiro; card=cartão; cash=dinheiro;
phone=telefone,telemóvel; today=hoje; tomorrow=amanhã; yesterday=ontem; now=agora; later=mais tarde,depois; day=dia; night=noite; morning=manhã; evening=noite; week=semana; month=mês; year=ano; time=tempo,hora;
hour=hora; minute=minuto; hot=quente; cold=frio; good=bom; bad=mau; big=grande; small=pequeno; new=novo; old=velho; beautiful=bonito,belo; ugly=feio; happy=feliz; sad=triste; tired=cansado; hungry=esfomeado,fome;
easy=fácil; difficult=difícil; fast=rápido; slow=lento; man=homem; woman=mulher; child=criança; boy=rapaz,menino; girl=rapariga,menina; friend=amigo; mother=mãe; father=pai; brother=irmão; sister=irmã; son=filho; daughter=filha; husband=marido; wife=mulher,esposa;
eat=comer; drink=beber,bebida; sleep=dormir; want=querer; need=precisar; know=saber,conhecer; understand=perceber,compreender; speak=falar; say=dizer; see=ver; look=olhar; hear=ouvir; buy=comprar; sell=vender; pay=pagar; work=trabalho,trabalhar; live=viver,morar; love=amor,amar; like=gostar,como; be=ser,estar; have=ter; do=fazer; make=fazer; give=dar; take=tomar,levar; find=encontrar; wait=esperar; read=ler; write=escrever;
who=quem; what=o que,que; where=onde; when=quando; why=porquê,porque; how=como; which=qual; and=e; or=ou; but=mas; with=com; without=sem; i=eu; you=tu,você; he=ele; she=ela; we=nós; they=eles,elas; my=meu,minha; dog=cão; cat=gato; bird=pássaro; tree=árvore; flower=flor; rain=chuva; sun=sol; wind=vento; weather=tempo;
book=livro; school=escola; language=língua; word=palavra; question=pergunta; answer=resposta; problem=problema; luggage=bagagem; suitcase=mala; passport=passaporte; discount=desconto; sale=saldo,venda; free=grátis,livre; size=tamanho; shoe=sapato; clothes=roupa; shirt=camisa; trousers=calças; dress=vestido; red=vermelho; blue=azul; green=verde; white=branco; black=preto; yellow=amarelo; one=um; two=dois; three=três; umbrella=guarda-chuva; fridge=frigorífico; towel=toalha; soap=sabonete''',
    'ru': '''привет=olá; здравствуйте=olá,bom dia; пока=adeus,tchau; спасибо=obrigado,obrigada; пожалуйста=por favor,de nada; извините=desculpe; простите=desculpe; да=sim; нет=não; не=não; дешёвый=barato; дешево=barato; дорогой=caro,querido; туалет=casa de banho,sanita; яйцо=ovo; яйца=ovo;
помощь=ajuda; помогите=socorro,ajuda; помочь=ajudar; билет=bilhete; чек=recibo,fatura,cheque; счёт=conta; сдача=troco; скидка=desconto; распродажа=saldo; открыто=aberto; открытый=aberto; закрыто=fechado; закрытый=fechado; открыть=abrir; закрыть=fechar; выход=saída; вход=entrada;
молоко=leite; сыр=queijo; хлеб=pão; вода=água; вино=vinho; пиво=cerveja; кофе=café; чай=chá; рыба=peixe; мясо=carne; курица=frango,galinha; говядина=vaca; свинина=porco; ветчина=fiambre,presunto; рис=arroz; соль=sal; сахар=açúcar; масло=manteiga,óleo; фрукт=fruta; яблоко=maçã; апельсин=laranja; картошка=batata; картофель=batata; помидор=tomate; лук=cebola; чеснок=alho; суп=sopa; салат=salada;
завтрак=pequeno-almoço; обед=almoço; ужин=jantar; меню=ementa; ложка=colher; вилка=garfo; нож=faca; тарелка=prato; стакан=copo; автобус=autocarro; поезд=comboio; машина=carro,máquina; такси=táxi; самолёт=avião; корабль=navio; лодка=barco; аэропорт=aeroporto; вокзал=estação; станция=estação; остановка=paragem; улица=rua; дорога=estrada,caminho; налево=esquerda; направо=direita; здесь=aqui; там=ali,lá; близко=perto; далеко=longe; пляж=praia; море=mar; гора=montanha; дом=casa; комната=quarto; ключ=chave; дверь=porta; окно=janela; кровать=cama; стол=mesa; стул=cadeira; кухня=cozinha; магазин=loja; рынок=mercado; супермаркет=supermercado;
аптека=farmácia; больница=hospital; врач=médico; лекарство=medicamento,remédio; боль=dor; температура=temperatura,febre; полиция=polícia; банк=banco; деньги=dinheiro; карта=cartão,mapa; телефон=telefone,telemóvel; сегодня=hoje; завтра=amanhã; вчера=ontem; сейчас=agora; потом=depois; день=dia; ночь=noite; утро=manhã; вечер=noite,tarde; неделя=semana; месяц=mês; год=ano; время=tempo,hora; час=hora; минута=minuto;
горячий=quente; холодный=frio; хороший=bom; плохой=mau; хорошо=bem; плохо=mal; большой=grande; маленький=pequeno; новый=novo; старый=velho; красивый=bonito,belo; красиво=bonito; счастливый=feliz; грустный=triste; усталый=cansado; голодный=esfomeado; лёгкий=fácil,leve; трудный=difícil; быстрый=rápido; быстро=depressa,rápido; медленный=lento; медленно=devagar; мужчина=homem; женщина=mulher; человек=pessoa,homem; ребёнок=criança; мальчик=menino,rapaz; девочка=menina; девушка=rapariga; друг=amigo; мать=mãe; мама=mamã,mãe; отец=pai; папа=papá,pai; брат=irmão; сестра=irmã; сын=filho; дочь=filha; муж=marido; жена=mulher,esposa;
есть=comer,haver; пить=beber; спать=dormir; хотеть=querer; знать=saber,conhecer; понимать=perceber,compreender; понять=perceber,compreender; говорить=falar,dizer; сказать=dizer; видеть=ver; смотреть=olhar,ver; слышать=ouvir; покупать=comprar; купить=comprar; продавать=vender; продать=vender; платить=pagar; заплатить=pagar; работа=trabalho; работать=trabalhar; жить=viver,morar; любовь=amor; любить=amar,gostar; нравиться=gostar; идти=ir,andar; ехать=ir; пойти=ir; прийти=vir,chegar; быть=ser,estar; делать=fazer; сделать=fazer; дать=dar; взять=tomar,pegar; искать=procurar; найти=encontrar; ждать=esperar; читать=ler; писать=escrever; мочь=poder; можно=pode,poder; нужно=precisar,preciso;
кто=quem; что=o que,que; где=onde; когда=quando; почему=porquê,porque; как=como; сколько=quanto; какой=qual,que; и=e; или=ou; но=mas; с=com; без=sem; я=eu; ты=tu; вы=você,vocês; он=ele; она=ela; мы=nós; они=eles,elas; мой=meu; собака=cão; кошка=gato,gata; кот=gato; птица=pássaro; дерево=árvore; цветок=flor; дождь=chuva; солнце=sol; ветер=vento; погода=tempo; книга=livro; школа=escola; язык=língua; слово=palavra; вопрос=pergunta,questão; ответ=resposta; багаж=bagagem; чемодан=mala; паспорт=passaporte; бесплатно=grátis; размер=tamanho; обувь=calçado; туфли=sapato; туфля=sapato; одежда=roupa; рубашка=camisa; брюки=calças; платье=vestido; красный=vermelho; синий=azul; зелёный=verde; белый=branco; чёрный=preto; жёлтый=amarelo; один=um; два=dois; три=três; зонт=guarda-chuva; холодильник=frigorífico; полотенце=toalha; мыло=sabonete; голова=cabeça; рука=mão,braço; нога=perna,pé; глаз=olho; сердце=coração''',
    'pt': '''troco=troco; aberto=aberto; fechado=fechado; vende-se=vender; aluga-se=alugar; arrenda-se=arrendar; precisa-se=precisar''',
}

pack = load(APP / 'packs/pt.json.gz')
heads = {r['t'].lower() for r in pack}
folded = {fold(t) for t in heads}
lead = {}
missing = set()
for lang, text in HAND.items():
    for item in re.split(r'[;\n]+', text):
        if '=' not in item:
            continue
        k, v = item.strip().split('=')
        vs = [w.strip() for w in v.split(',')]
        missing |= {w for w in vs if w not in heads}
        vs = [w for w in vs if w in heads]
        if vs:
            lead[fold(k)] = vs
hand = len(lead)

cards = []
for f in sorted(glob.glob(str(ROOT / 'data/deck/*.json'))):
    d = json.load(open(f))
    if d['meta'].get('course') == 'pt':
        cards += d['cards']
d1 = ROOT / 'build/d1/cards.json'
ru = {}
if d1.exists():
    raw = json.load(open(d1))
    rows = raw if isinstance(raw, list) else raw.get('cards') or raw.get('results') or []
    if rows and isinstance(rows[0], dict) and 'results' in rows[0]:
        rows = rows[0]['results']
    ru = {r['id']: r.get('trans_ru') or '' for r in rows}
for c in sorted(cards, key=lambda c: c.get('freq') or 10**6):
    t = str(c.get('pt', '')).lower()
    if t not in heads or 'proverb' in (c.get('tags') or []):
        continue
    for gloss in (c.get('trans') or '', ru.get(c['id'], '')):
        g = re.split(r'[;,/(]', gloss)[0].strip(' .!?')
        g = re.sub(r'^(to|a|an|the) ', '', g, flags=re.I)
        k = fold(g)
        # A Portuguese headword spelled the same keeps its own ranking.
        if len(k) < 2 or ' ' in k or k in lead or k in folded:
            continue
        lead[k] = [t]

def forms(name):
    out = {}
    ld = load(APP / f'packs/{name}.json.gz')['rows']
    own = {r['t'].lower() for r in ld if r.get('d')}
    for r in ld:
        t = r['t'].lower()
        if r.get('of') and not r.get('d') and (t not in own or name == 'endef' and r['t'] in ('went',)):
            out.setdefault(fold(t), fold(r['of']))
    return out

pt = {}
for f in glob.glob(str(APP / 'explain/pt/*.json.gz')):
    for k, blocks in load(f).items():
        for b in blocks:
            if b.get('nf') and b['p'] != 'verb':
                m = re.match(r'^(?:Plural|Feminino plural|Feminino) de ([\w-]+)\.', b['s'][0]['d'])
                if m and m[1] in heads and k not in heads:
                    pt.setdefault(fold(k), m[1])
for k in [*pt]:
    if k in folded:
        del pt[k]
# The commonest forms whose spelling is also a rare headword of its own.
pt.update({'ovos': 'ovo', 'fechada': 'fechado', 'portuguesa': 'português', 'feitas': 'feito', 'feita': 'feito', 'aberta': 'aberto'})
force = sorted(fold(x.split('=')[0]) for x in HAND['pt'].split(';'))
data = {'lead': lead, 'force': force, 'ru': forms('rudef'), 'en': forms('endef'), 'pt': pt}
out = APP / 'packs/query_lead.json.gz'
with open(out, 'wb') as fh, gzip.GzipFile(fileobj=fh, mode='wb', mtime=0, compresslevel=9, filename='') as gz:
    gz.write(json.dumps(data, ensure_ascii=False, separators=(',', ':'), sort_keys=True).encode())
print({k: len(v) for k, v in data.items()}, 'by hand', hand, 'bytes', out.stat().st_size)
print('not headwords:', sorted(missing))
