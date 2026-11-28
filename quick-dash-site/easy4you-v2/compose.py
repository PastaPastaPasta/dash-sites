import math
import os
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H = 1080, 1350
FPS = 30
BAND = 156
TERM_BG = (39, 40, 34)
BAND_BG = (24, 25, 21)
ACCENT = (102, 217, 239)
INK = (248, 248, 242)
MUTED = (170, 170, 160)
GREEN = (74, 222, 128)
CROP_Y0 = 80
FOOT_Y = BAND + 8
FOOT_H = H - FOOT_Y - 14

FR = 'fr'
SD, SP = sys.argv[1], sys.argv[2]
OUT = 'out'
os.makedirs(OUT, exist_ok=True)


def font(names, size):
    for name in names:
        for d in ['/usr/share/fonts/truetype/noto', '/usr/share/fonts/truetype/dejavu', '/usr/share/fonts/opentype/noto']:
            p = os.path.join(d, name)
            if os.path.exists(p):
                return ImageFont.truetype(p, size)
    raise SystemExit(f'no font {names}')


BOLD = font(['NotoSans-Bold.ttf', 'DejaVuSans-Bold.ttf'], 46)
SUB = font(['NotoSans-Regular.ttf', 'DejaVuSans.ttf'], 29)
CARD_BIG = font(['NotoSans-Bold.ttf', 'DejaVuSans-Bold.ttf'], 64)
CARD_SUB = font(['NotoSans-Regular.ttf', 'DejaVuSans.ttf'], 34)
NUM = font(['NotoSans-Bold.ttf', 'DejaVuSans-Bold.ttf'], 30)

_cache = {}


def term(t):
    i = max(1, min(2833, int(round(t * FPS)) + 1))
    if i not in _cache:
        if len(_cache) > 60:
            _cache.clear()
        _cache[i] = Image.open(f'{FR}/{i:05d}.png').convert('RGB')
    return _cache[i]


def band(img, step, title, sub):
    d = ImageDraw.Draw(img)
    d.rectangle([0, 0, W, BAND], fill=BAND_BG)
    d.rectangle([0, BAND, W, BAND + 2], fill=(55, 56, 50))
    x = 44
    if step:
        d.ellipse([x, 34, x + 50, 84], fill=ACCENT)
        d.text((x + 25, 59), str(step), font=NUM, fill=BAND_BG, anchor='mm')
        x += 72
    d.text((x, 60), title, font=BOLD, fill=INK, anchor='lm')
    d.text((x, 116), sub, font=SUB, fill=MUTED, anchor='lm')


def term_frame(t, step, title, sub, region=None):
    img = Image.new('RGB', (W, H), TERM_BG)
    src = term(t)
    y0, y1 = region or (CROP_Y0, CROP_Y0 + FOOT_H)
    crop = src.crop((0, y0, src.width, y1))
    img.paste(crop, ((W - src.width) // 2, FOOT_Y + (FOOT_H - (y1 - y0)) // 2))
    band(img, step, title, sub)
    return img


def warp(a, b, dur, k):
    n = int(round(dur * FPS))
    for f in range(n):
        u = f / max(1, n - 1)
        yield a + (b - a) * (u - k * math.sin(2 * math.pi * u) / (2 * math.pi))


def rounded(im, r):
    mask = Image.new('L', im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, im.width - 1, im.height - 1], r, fill=255)
    return mask


def shadowed_paste(img, im, xy, r):
    sh = Image.new('RGBA', (im.width + 80, im.height + 80), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([40, 48, 40 + im.width, 48 + im.height], r, fill=(0, 0, 0, 150))
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    img.paste(sh, (xy[0] - 40, xy[1] - 40), sh)
    img.paste(im, xy, rounded(im, r))


def browser_chrome(shot, width):
    h = int(shot.height * width / shot.width)
    page = shot.resize((width, h), Image.LANCZOS)
    bar = 46
    win = Image.new('RGB', (width, h + bar), (32, 34, 40))
    d = ImageDraw.Draw(win)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse([18 + i * 22, 17, 30 + i * 22, 29], fill=c)
    d.rounded_rectangle([96, 9, width - 96, 37], 14, fill=(20, 22, 26))
    d.text((width // 2, 23), 'easy4you.dash.site', font=font(['NotoSans-Regular.ttf', 'DejaVuSans.ttf'], 19), fill=(200, 200, 205), anchor='mm')
    win.paste(page, (0, bar))
    return win


def phone_frame(shot, width):
    h = int(shot.height * width / shot.width)
    page = shot.resize((width, h), Image.LANCZOS)
    bezel = 14
    body = Image.new('RGB', (width + 2 * bezel, h + 2 * bezel), (14, 15, 17))
    body.paste(page, (bezel, bezel), rounded(page, 38))
    return body


def site_bg():
    img = Image.new('RGB', (W, H), TERM_BG)
    return img


SITE_TITLE = ('Live: easy4you.dash.site', 'no server · no hosting bill · one DashPay scan')

frames = []

# 1. prompt
P1 = ('Ask Claude Code for a site', 'one sentence + a .dash name you own')
for f in range(int(5.1 * FPS)):
    frames.append(('t', 1.9 + f / FPS, 1, *P1, (1000, 1310)))
for f in range(int(2.0 * FPS)):
    frames.append(('t', 8.6, 1, *P1))
# 2. writes the page (smooth ramp)
for t in warp(8.6, 60.0, 5.5, 0.85):
    frames.append(('t', t, 2, 'Claude writes the page', 'sped up'))
# 3. cost, QR, button
for t in warp(60.0, 75.5, 5.0, 0.55):
    frames.append(('t', t, 3, 'Cost, then a QR + Open in DashPay', 'about 0.0023 DASH · always QR, always button'))
for f in range(int(3.6 * FPS)):
    frames.append(('t', 75.5, 3, 'Cost, then a QR + Open in DashPay', 'about 0.0023 DASH · always QR, always button'))
CARD_AT = len(frames)
for f in range(int(2.2 * FPS)):
    frames.append(('card', f))
# 4. published
P4 = ('Published to Dash Platform', 'verified with proofs · cost 0.00227 DASH')
for t in warp(76.9, 87.5, 3.6, 0.6):
    frames.append(('t', t, 4, *P4, (884, 1310)))
for f in range(int(3.0 * FPS)):
    frames.append(('t', 87.5, 4, *P4, (884, 1310)))
SITE_AT = len(frames)
nd = len(os.listdir(SD))
np_ = len(os.listdir(SP))
for f in range(nd):
    frames.append(('desk', f))
for f in range(np_):
    frames.append(('phone', f))
for f in range(int(2.8 * FPS)):
    frames.append(('both', f))

card_prev = None
card_next = None


def card(f):
    n = int(2.2 * FPS)
    img = Image.new('RGB', (W, H), BAND_BG)
    d = ImageDraw.Draw(img)
    cx, cy = W // 2, H // 2
    d.ellipse([cx - 70, cy - 230, cx + 70, cy - 90], fill=GREEN)
    d.line([(cx - 34, cy - 160), (cx - 8, cy - 134), (cx + 38, cy - 186)], fill=BAND_BG, width=16, joint='curve')
    d.text((cx, cy - 10), 'Scanned in DashPay', font=CARD_BIG, fill=INK, anchor='mm')
    d.text((cx, cy + 62), 'approved on the phone', font=CARD_SUB, fill=MUTED, anchor='mm')
    d.text((cx, cy + 108), 'the wait for the scan is cut', font=CARD_SUB, fill=(120, 120, 112), anchor='mm')
    flat = Image.new('RGB', (W, H), BAND_BG)
    fade = 5
    if f < fade:
        return Image.blend(flat, img, (f + 1) / fade)
    if f >= n - fade:
        return Image.blend(img, flat, (f - (n - fade) + 1) / fade)
    return img


def desk(f):
    img = site_bg()
    win = browser_chrome(Image.open(f'{SD}/{f:04d}.png').convert('RGB'), 1040)
    y = FOOT_Y + (FOOT_H - win.height) // 2
    shadowed_paste(img, win, ((W - win.width) // 2, y), 16)
    band(img, None, *SITE_TITLE)
    return img


def phone(f):
    img = site_bg()
    ph = phone_frame(Image.open(f'{SP}/{f:04d}.png').convert('RGB'), 500)
    y = FOOT_Y + (FOOT_H - ph.height) // 2
    shadowed_paste(img, ph, ((W - ph.width) // 2, y), 50)
    band(img, None, *SITE_TITLE)
    return img


both_cache = None


def both(f):
    global both_cache
    if both_cache is None:
        img = site_bg()
        win = browser_chrome(Image.open(f'{SD}/{0:04d}.png').convert('RGB'), 900)
        shadowed_paste(img, win, (44, FOOT_Y + 60), 16)
        ph = phone_frame(Image.open(f'{SP}/{0:04d}.png').convert('RGB'), 330)
        shadowed_paste(img, ph, (W - ph.width - 50, FOOT_Y + FOOT_H - ph.height - 20), 40)
        band(img, None, *SITE_TITLE)
        both_cache = img
    return both_cache


def render(spec):
    kind = spec[0]
    if kind == 't':
        return term_frame(*spec[1:])
    if kind == 'card':
        return card(spec[1])
    if kind == 'desk':
        return desk(spec[1])
    if kind == 'phone':
        return phone(spec[1])
    return both(spec[1])


card_prev = render(frames[CARD_AT - 1])
card_next = render(frames[CARD_AT + int(2.2 * FPS)])
for i, spec in enumerate(frames):
    render(spec).save(f'{OUT}/{i:05d}.png', compress_level=1)
print('frames', len(frames), 'seconds', round(len(frames) / FPS, 2), 'site starts', round(SITE_AT / FPS, 2))
