# Converts a source picture into the library format and saves it as images/<exercise_id>.png.
#   python tools/add_image.py <source image> <exercise_id> [--no-backup]
# Format rules: PNG, white background (transparency is flattened onto white), longest side at most 512 px,
# aspect ratio kept (images are NOT square), small images are NOT enlarged.
# Backup: the untouched source (and, when replacing, the previous library image as <id>_OLD.png) is copied to
# OneDrive\<גיבויים>\<תמונות מקור...> if that folder exists. The exercise record itself is edited separately.
import os, sys, glob, shutil
from PIL import Image

args = [a for a in sys.argv[1:] if not a.startswith('--')]
if len(args) != 2:
    sys.exit(__doc__)
src, ex_id = args
proj = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
target = os.path.join(proj, 'images', ex_id + '.png')

backup = None
if '--no-backup' not in sys.argv:
    for od in glob.glob(os.path.join(os.path.expanduser('~'), 'OneDrive*')):
        for g in os.listdir(od):
            if g.startswith('גיבויים'):
                for sub in os.listdir(os.path.join(od, g)):
                    if sub.startswith('תמונות מקור'):
                        backup = os.path.join(od, g, sub)
    if backup is None:
        print('NOTE: backup folder not found - nothing was backed up')

if backup:
    shutil.copy2(src, os.path.join(backup, ex_id + os.path.splitext(src)[1]))
    if os.path.exists(target):
        n, old = 0, os.path.join(backup, ex_id + '_OLD.png')
        while os.path.exists(old):
            n += 1; old = os.path.join(backup, f'{ex_id}_OLD{n}.png')
        shutil.copy2(target, old)

im = Image.open(src)
if im.mode in ('RGBA', 'LA', 'P'):
    im = im.convert('RGBA'); bg = Image.new('RGBA', im.size, (255, 255, 255, 255)); bg.alpha_composite(im); im = bg
im = im.convert('RGB')
scale = min(1.0, 512 / max(im.size))
if scale < 1.0:
    im = im.resize((round(im.size[0] * scale), round(im.size[1] * scale)), Image.LANCZOS)
im.save(target, 'PNG', optimize=True)
print('saved', target, im.size)
