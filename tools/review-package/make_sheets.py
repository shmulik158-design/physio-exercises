import json, os, sys
from PIL import Image, ImageDraw, ImageFont

root = sys.argv[1]
out_dir = os.path.join(os.path.expanduser("~"), "Desktop", "חבילת ביקורת - מאגר תרגילים", "05_image_sheets")
sys.stdout.reconfigure(encoding="utf-8")
os.makedirs(out_dir, exist_ok=True)
data = json.load(open(os.path.join(root, "exercises.json"), encoding="utf-8-sig"))

COLS, ROWS, TILE, LABEL, GAP = 6, 4, 250, 34, 10
PER = COLS * ROWS
try:
    font = ImageFont.truetype("arial.ttf", 15)
except Exception:
    font = ImageFont.load_default()

sheets = [data[i:i + PER] for i in range(0, len(data), PER)]
for n, chunk in enumerate(sheets, 1):
    W = COLS * (TILE + GAP) + GAP
    H = ROWS * (TILE + LABEL + GAP) + GAP
    sheet = Image.new("RGB", (W, H), "white")
    d = ImageDraw.Draw(sheet)
    for i, e in enumerate(chunk):
        c, r = i % COLS, i // COLS
        x = GAP + c * (TILE + GAP)
        y = GAP + r * (TILE + LABEL + GAP)
        im = Image.open(os.path.join(root, "images", e["image_file"])).convert("RGB")
        im.thumbnail((TILE, TILE), Image.LANCZOS)
        d.rectangle([x, y, x + TILE, y + TILE], outline=(200, 200, 200))
        sheet.paste(im, (x + (TILE - im.size[0]) // 2, y + (TILE - im.size[1]) // 2))
        label = e["id"]
        d.text((x + 3, y + TILE + 4), label[:34], fill=(20, 20, 20), font=font)
        if len(label) > 34:
            d.text((x + 3, y + TILE + 18), label[34:68], fill=(20, 20, 20), font=font)
    path = os.path.join(out_dir, f"sheet_{n}_of_{len(sheets)}.png")
    sheet.save(path, "PNG", optimize=True)
    print(os.path.basename(path), f"ids {chunk[0]['id']} .. {chunk[-1]['id']}", os.path.getsize(path) // 1024, "KB")
