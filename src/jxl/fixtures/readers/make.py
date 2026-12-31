import hashlib, json, os, random, struct, subprocess
import cv2, etcpak, numpy, qoi
from PIL import Image
from psd_tools import PSDImage

W, H = 23, 17
def pattern():
	image = Image.new('RGBA', (W, H))
	image.putdata([(x * 11 % 256, y * 15 % 256, (x // 6 + y // 5) * 60 % 256, 255 if x < 12 else (x * y * 7) % 256) for y in range(H) for x in range(W)])
	return image

def run(*args): subprocess.run(args, check=True, capture_output=True)
rgba, rgb, gray = pattern(), pattern().convert('RGB'), pattern().convert('L')
rgba.save('source.png'); rgb.save('source-rgb.png'); gray.save('source-gray.png')
few = rgb.quantize(16)
few.save('source-few.png')

made = {}
def pillow(name, image, **options): image.save(name, **options); made[name] = 'pillow'
pillow('pillow-24.tga', rgb)
pillow('pillow-24-rle-top.tga', rgb, compression='tga_rle', orientation=1)
pillow('pillow-32-rle.tga', rgba, compression='tga_rle')
pillow('pillow-gray.tga', gray)
pillow('pillow-gray-alpha-rle.tga', rgba.convert('LA'), compression='tga_rle')
pillow('pillow-mapped.tga', few)
pillow('pillow-mapped-rle.tga', few, compression='tga_rle')
def magick(name, source, *options): run('convert', source, *options, name); made[name] = 'magick'
magick('magick-24.tga', 'source-rgb.png', '-compress', 'none')
magick('magick-32-rle.tga', 'source.png', '-compress', 'RLE')
magick('magick-gray.tga', 'source-gray.png', '-compress', 'none')
magick('magick-mapped.tga', 'source-few.png', '-compress', 'none')
def ffmpeg(name, source, fmt, *options): run('ffmpeg', '-y', '-i', source, '-pix_fmt', fmt, *options, name); made[name] = 'ffmpeg'
ffmpeg('ffmpeg-555.tga', 'source-rgb.png', 'rgb555le', '-rle', '0')
ffmpeg('ffmpeg-555-rle.tga', 'source-rgb.png', 'rgb555le')
ffmpeg('ffmpeg-32.tga', 'source.png', 'bgra', '-rle', '0')
ffmpeg('ffmpeg-mapped-rle.tga', 'source-few.png', 'pal8')

given = {'pillow-gray-alpha-rle.tga': rgba.convert('LA').convert('RGBA').tobytes()}
def samples(name, writer):
	if name in given: return given[name]
	if name.endswith('.pfm'): return floats(name)
	if name.endswith('.dds'): return Image.open(name).convert('RGBA').tobytes() if writer != 'pillow' or 'dxt' in name or 'bc5' in name else subprocess.run(['convert', name, '-depth', '8', 'rgba:-'], check=True, capture_output=True).stdout
	if name.endswith('.qoi'):
		if writer == 'reference': return Image.open(name).convert('RGBA').tobytes()
		image = qoi.read(name)
		return (image if image.shape[2] == 4 else numpy.dstack([image, numpy.full((H, W), 255, numpy.uint8)])).tobytes()
	if name.endswith('.pam'): return subprocess.run(['convert', name, '-depth', '8', 'rgba:-'], check=True, capture_output=True).stdout
	if name.endswith('.psd'): return psdtools(name)
	if writer == 'pillow': return subprocess.run(['convert', name, '-auto-orient', '-depth', '8', 'rgba:-'], check=True, capture_output=True).stdout
	return Image.open(name).convert('RGBA').tobytes()
def gimp():
	save = lambda src, dst: f'(let* ((img (car (gimp-file-load RUN-NONINTERACTIVE "{src}" "{src}"))) (d (car (gimp-image-get-active-layer img)))) (file-psd-save RUN-NONINTERACTIVE img d "{dst}" "{dst}" 1 0))'
	pairs = [('source-rgb.png', 'gimp-rgb.psd'), ('source.png', 'gimp-rgba.psd'), ('source-gray.png', 'gimp-gray.psd'), ('source-la.png', 'gimp-gray-alpha.psd'), ('source-few.png', 'gimp-indexed.psd')]
	script = ''.join(save(*pair) for pair in pairs) + '(let* ((img (car (gimp-file-load RUN-NONINTERACTIVE "source-rgb.png" "source-rgb.png"))) (top (car (gimp-file-load-layer RUN-NONINTERACTIVE img "source.png")))) (gimp-image-insert-layer img top 0 -1) (gimp-image-convert-precision img PRECISION-U16-GAMMA) (file-psd-save RUN-NONINTERACTIVE img top "gimp-16-layers.psd" "gimp-16-layers.psd" 1 0)) (gimp-quit 0)'
	run('gimp', '-i', '-d', '-f', '-b', script)
	for name in [p[1] for p in pairs] + ['gimp-16-layers.psd']: made[name] = 'gimp'
rgba.convert('LA').save('source-la.png')
gimp()
magick('magick-rgb.psd', 'source-rgb.png')
magick('magick-rgb16.psd', 'source-rgb.png', '-depth', '16')
magick('magick-gray.psd', 'source-gray.png')
magick('magick-rgba.psd', 'source.png')
magick('magick-bitmap.psd', 'source-gray.png', '-monochrome')
def floats(name):
	if name == 'magick-gray.pfm':
		raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', name, '-f', 'rawvideo', '-pix_fmt', 'grayf32le', '-'], check=True, capture_output=True).stdout
		rgb = numpy.dstack([numpy.frombuffer(raw, '<f4').reshape(H, W)] * 3)
	elif name.startswith('magick'):
		raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', name, '-f', 'rawvideo', '-pix_fmt', 'gbrpf32le', '-'], check=True, capture_output=True).stdout
		g, b, r = numpy.frombuffer(raw, '<f4').reshape(3, H, W)
		rgb = numpy.dstack([r, g, b])
	else: rgb = cv2.imread(name, cv2.IMREAD_UNCHANGED)[:, :, ::-1]
	return numpy.dstack([rgb, numpy.ones((H, W))]).astype('<f4').tobytes()
def psdtools(name):
	image = PSDImage.open(name).topil()
	if image.mode.startswith(('I', 'F')): raise SystemExit('psd-tools gives ' + image.mode + ' for ' + name)
	return image.convert('RGBA').tobytes()
given['magick-rgba.psd'] = rgba.tobytes()
def tool(name, writer, *command):
	with open(name, 'wb') as out: subprocess.run(command, check=True, stdout=out, stderr=subprocess.DEVNULL)
	made[name] = writer
pillow('pillow.ppm', rgb); pillow('pillow.pgm', gray); pillow('pillow.pbm', gray.convert('1'))
magick('magick-ascii.ppm', 'source-rgb.png', '-compress', 'none')
magick('magick-ascii.pgm', 'source-gray.png', '-compress', 'none')
magick('magick-ascii.pbm', 'source-gray.png', '-monochrome', '-compress', 'none')
magick('magick-16.ppm', 'source-rgb.png', '-depth', '16', '-evaluate', 'multiply', '0.7')
tool('netpbm-1023.pgm', 'netpbm', 'pamdepth', '1023', 'pillow.pgm')
tool('netpbm-ascii.pbm', 'netpbm', 'pnmtoplainpnm', 'pillow.pbm')
tool('netpbm-rgba.pam', 'netpbm', 'pngtopam', '-alphapam', 'source.png')
ffmpeg('ffmpeg-rgba.pam', 'source.png', 'rgba'); ffmpeg('ffmpeg-gray16.pgm', 'source-gray.png', 'gray16be')
magick('magick.pfm', 'source-rgb.png')
magick('magick-gray.pfm', 'source-gray.png')
ffmpeg('ffmpeg.pfm', 'source-rgb.png', 'gbrpf32le')
def reference(name, image, **options): qoi.write(name, numpy.array(image), **options); made[name] = 'reference'
reference('reference-rgba.qoi', rgba); reference('reference-rgb.qoi', rgb); reference('reference-linear.qoi', rgb, colorspace=qoi.QOIColorSpace.LINEAR)
ffmpeg('ffmpeg-rgba.qoi', 'source.png', 'rgba'); pillow('pillow.qoi', rgba)
magick('magick-dxt1.dds', 'source-rgb.png', '-define', 'dds:compression=dxt1', '-define', 'dds:mipmaps=0')
magick('magick-dxt1-clear.dds', 'source.png', '-define', 'dds:compression=dxt1', '-define', 'dds:mipmaps=0')
magick('magick-dxt5.dds', 'source.png', '-define', 'dds:compression=dxt5')
magick('magick-none.dds', 'source.png', '-define', 'dds:compression=none', '-define', 'dds:mipmaps=0')
pillow('pillow-rgb.dds', rgb); pillow('pillow-rgba.dds', rgba); pillow('pillow-gray.dds', gray)
pillow('pillow-dxt3.dds', rgba, pixel_format='DXT3'); pillow('pillow-bc5.dds', rgb, pixel_format='BC5')
def nvidia(name, *options): run('nvcompress', *options, 'source.png', name); made[name] = 'nvidia'
nvidia('nvidia-bc1.dds', '-nomips', '-bc1'); nvidia('nvidia-bc2.dds', '-nomips', '-bc2'); nvidia('nvidia-bc3.dds', '-bc3')
nvidia('nvidia-bc4.dds', '-nomips', '-bc4')
def dx10(name, width, height, dxgi, blocks):
	header = struct.pack('<4sIIIIIII44xII4sIIIII20x', b'DDS ', 124, 0x1007, height, width, 0, 0, 1, 32, 4, b'DX10', 0, 0, 0, 0, 0)
	open(name, 'wb').write(header + struct.pack('<IIIII', dxgi, 3, 0, 1, 0) + blocks)
padded = Image.new('RGBA', (24, 20)); padded.paste(rgba)
dx10('etcpak-bc7.dds', W, H, 98, etcpak.compress_bc7(padded.tobytes(), 24, 20)); made['etcpak-bc7.dds'] = 'etcpak'
random.seed(332)
def noise(name, dxgi, size):
	blocks = bytearray(random.randbytes(64 * 64 * size))
	if dxgi == 98:
		for at in range(0, len(blocks), size): mode = at // size % 8; blocks[at] = blocks[at] >> mode + 1 << mode + 1 & 255 | 1 << mode
	dx10(name, 256, 256, dxgi, bytes(blocks)); made[name] = 'noise'
noise('noise-bc1.dds', 71, 8); noise('noise-bc2.dds', 74, 16); noise('noise-bc3.dds', 77, 16); noise('noise-bc7.dds', 98, 16)
noise('noise-bc4.dds', 80, 8); noise('noise-bc5.dds', 83, 16)
def square(side): return pattern().resize((side, side), Image.NEAREST)
def icns(name, *sides):
	sources = []
	for side in sides: square(side).save(f'source-{side}.png'); sources.append(f'source-{side}.png')
	run('png2icns', name, *sources); made[name] = 'libicns'
icns('libicns-16.icns', 16); icns('libicns-32.icns', 32); icns('libicns-48.icns', 48); icns('libicns-128.icns', 128); icns('libicns-sizes.icns', 16, 32, 128)
square(256).save('pillow.icns'); made['pillow.icns'] = 'pillow'
def runs(plane):
	out, i = bytearray(), 0
	while i < len(plane):
		n = 1
		while i + n < len(plane) and n < 130 and plane[i + n] == plane[i]: n += 1
		if n >= 3: out += bytes([n + 125, plane[i]]); i += n; continue
		j = i
		while j < len(plane) and j - i < 128 and not (j + 2 < len(plane) and plane[j] == plane[j + 1] == plane[j + 2]): j += 1
		out += bytes([j - i - 1]) + plane[i:j]; i = j
	return bytes(out)
r, g, b, a = square(32).split()
entry = b'ARGB' + b''.join(runs(c.tobytes()) for c in (a, r, g, b))
open('hand-argb.icns', 'wb').write(b'icns' + struct.pack('>I', 16 + len(entry)) + b'ic05' + struct.pack('>I', 8 + len(entry)) + entry); made['hand-argb.icns'] = 'hand'
def hand(name, *entries):
	body = b''.join(kind + struct.pack('>I', 8 + len(data)) + data for kind, data in entries)
	open(name, 'wb').write(b'icns' + struct.pack('>I', 8 + len(body)) + body); made[name] = 'hand-libicns'
r, g, b, a = square(128).split()
hand('hand-it32.icns', (b'it32', bytes(4) + b''.join(runs(c.tobytes()) for c in (r, g, b))), (b't8mk', a.tobytes()))
r, g, b, a = square(32).split()
hand('hand-unpacked.icns', (b'il32', Image.merge('RGBA', (a.point(lambda _: 0), r, g, b)).tobytes()), (b'l8mk', a.tobytes()))
def largest(name, writer):
	if name == 'hand-jp2.icns': return square(128).tobytes(), 128, 'source'
	if writer == 'hand': return square(32).tobytes(), 32, 'source'
	data = open(name, 'rb').read(); at, best = 8, b''
	while at < len(data):
		size = struct.unpack('>I', data[at + 4:at + 8])[0]; body = data[at + 8:at + size]
		if body[:4] == b'\x89PNG' and (not best or body[16:20] > best[16:20]): best = body
		at += size
	if best: return best, int.from_bytes(best[16:20], 'big'), 'entry'
	os.makedirs('out.d', exist_ok=True); run('icns2png', '-x', name, '-o', 'out.d')
	images = [Image.open('out.d/' + n).convert('RGBA') for n in os.listdir('out.d')]
	for n in os.listdir('out.d'): os.remove('out.d/' + n)
	image = max(images, key=lambda i: i.width)
	return image.tobytes(), image.width, 'libicns'
def opj(name, source, *options): run('opj_compress', '-i', source, '-o', name, '-n', '3', *options); made[name] = 'opj'
opj('opj-rgb.jp2', 'source-rgb.png'); opj('opj-rgba.jp2', 'source.png'); opj('opj-gray.j2k', 'source-gray.png'); opj('opj-tiles.jp2', 'source-rgb.png', '-t', '8,8')
pattern16 = numpy.array([(x * 2857 + y * 17) % 65536 for y in range(H) for x in range(W)], numpy.uint16).reshape(H, W)
cv2.imwrite('source-16.png', pattern16); opj('opj-gray16.jp2', 'source-16.png')
pillow('pillow.jp2', rgb, irreversible=False); pillow('pillow-rgba.j2k', rgba, irreversible=False, no_jp2=True)
ffmpeg('ffmpeg.jp2', 'source-rgb.png', 'rgb24', '-strict', 'unofficial', '-c:v', 'jpeg2000', '-pred', 'dwt53')
opj('opj-lossy.jp2', 'source-rgb.png', '-r', '4', '-I')
ffmpeg('ffmpeg-420.jp2', 'source-rgb.png', 'yuv420p', '-vf', 'crop=22:16:0:0', '-strict', 'unofficial', '-c:v', 'jpeg2000')
def uuid(kind, body): return struct.pack('>I', 24 + len(body)) + b'uuid' + kind + body
boxes = uuid(bytes.fromhex('be7acfcb97a942e89c71999491e3afac'), b'<x:xmpmeta xmlns:x="adobe:ns:meta/"/>') + uuid(b'JpgTiffExif->JP2', b'II*\x00\x08\x00\x00\x00\x01\x00\x12\x01\x03\x00\x01\x00\x00\x00\x06\x00\x00\x00\x00\x00\x00\x00')
open('hand-boxes.jp2', 'wb').write(open('opj-rgb.jp2', 'rb').read() + boxes); made['hand-boxes.jp2'] = 'hand'
square(128).save('source-128.png'); opj('source-128.jp2', 'source-128.png')
hand('hand-jp2.icns', (b'ic07', open('source-128.jp2', 'rb').read())); os.remove('source-128.jp2'); del made['source-128.jp2']
def whole(image): return image.convert('RGBA').tobytes()
def jp2(name):
	if name == 'opj-gray16.jp2':
		g = pattern16.astype('<u2'); return numpy.dstack([g, g, g, numpy.full((H, W), 65535, '<u2')]).astype('<u2').tobytes(), 'source'
	if name in ('opj-lossy.jp2', 'ffmpeg-420.jp2'):
		run('opj_decompress', '-i', name, '-o', 'source-lossy.png'); return whole(Image.open('source-lossy.png')), 'opj_decompress'
	return whole(rgba if 'rgba' in name else gray if 'gray' in name else rgb), 'source'
expected = {}
for name, writer in sorted(made.items()):
	if name.endswith('.icns'):
		pixels, side, second = largest(name, writer)
		expected[name] = {'width': side, 'height': side, 'sha256': hashlib.sha256(pixels).hexdigest(), 'second': second}
		continue
	if name.endswith(('.jp2', '.j2k')):
		pixels, second = jp2(name)
		expected[name] = {'width': 22 if '420' in name else W, 'height': 16 if '420' in name else H, 'sha256': hashlib.sha256(pixels).hexdigest(), 'second': second}
		continue
	width, height = (256, 256) if writer == 'noise' else (W, H)
	pixels = samples(name, writer)
	second = 'source' if name in given else 'psd-tools' if name.endswith('.psd') else 'magick' if writer == 'pillow' else 'pillow'
	if name.endswith('.pfm'): second = 'ffmpeg' if writer == 'magick' else 'opencv'
	if name.endswith('.pam'): second = 'magick'
	if name.endswith('.dds') and (writer != 'pillow' or 'dxt' in name or 'bc5' in name): second = 'pillow'
	if name.endswith('.qoi'): second = 'pillow' if writer == 'reference' else 'reference'
	wide = {'magick-16.ppm', 'netpbm-1023.pgm', 'ffmpeg-gray16.pgm'}
	if name.endswith('.psd') and open(name, 'rb').read()[23] == 16 or name in wide:
		pixels, second = subprocess.run(['convert', name + ('[0]' if name.endswith('.psd') else ''), '-depth', '16', '-endian', 'LSB', 'rgba:-'], check=True, capture_output=True).stdout, 'magick'
	assert len(pixels) == width * height * (16 if name.endswith('.pfm') else 8 if name in wide or name.endswith('.psd') and open(name, 'rb').read()[23] == 16 else 4), name
	expected[name] = {'width': width, 'height': height, 'sha256': hashlib.sha256(pixels).hexdigest(), 'second': second}
for source in [n for n in os.listdir('.') if n.startswith('source')]: os.remove(source)
os.path.isdir('out.d') and os.rmdir('out.d')
json.dump(expected, open('expected.json', 'w'), indent=1)
