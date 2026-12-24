"""把四人对比截图拼成 2×2 一张证据图。"""
from PIL import Image, ImageDraw

paths = [f"docs/SCREENSHOTS/v1.26-writer-w{i}.png" for i in (1, 2, 3, 4)]
images = [Image.open(path).convert("RGB") for path in paths]
width, height = images[0].size
gap = 12
label = 26
canvas = Image.new("RGB", (width * 2 + gap * 3, (height + label) * 2 + gap * 3), (250, 249, 246))
draw = ImageDraw.Draw(canvas)
for index, image in enumerate(images):
    column = index % 2
    row = index // 2
    x = gap + column * (width + gap)
    y = gap + row * (height + label + gap)
    draw.text((x + 4, y + 5), f"W{index + 1} real-harvest glyphs", fill=(31, 29, 26))
    canvas.paste(image, (x, y + label))
canvas.save("docs/SCREENSHOTS/v1.26-four-writers-compare.png")
print(canvas.size)
