// SPDX-License-Identifier: AGPL-3.0-only
#include <libraw/libraw.h>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

class File : public LibRaw_buffer_datastream {
public:
	bool past = false;
	File(const void *bytes, size_t size, int filler) : LibRaw_buffer_datastream(bytes, size), filler(filler) {}
	int read(void *to, size_t size, size_t count) override {
		const size_t asked = size * count, from = (size_t)tell();
		const int got = LibRaw_buffer_datastream::read(to, size, count);
		const size_t there = (size_t)tell() - from;
		if (there >= asked) return got;
		past = true;
		if (filler < 0) return got;
		memset((char *)to + there, filler, asked - there);
		return (int)count;
	}
	int get_char() override {
		const int byte = LibRaw_buffer_datastream::get_char();
		if (byte >= 0) return byte;
		past = true;
		return filler;
	}
private:
	const int filler;
};
LibRaw *reader();
static LibRaw *raw;
static File *file;
static std::string said;
static std::vector<uint16_t> values;

static void text(const char *key, const char *value) {
	said += ",\""; said += key; said += "\":\"";
	for (const unsigned char *c = (const unsigned char *)value; *c; c++) {
		if (*c == '"' || *c == '\\') { said += '\\'; said += *c; }
		else if (*c >= 32 && *c < 127) said += *c;
	}
	said += '"';
}
static void number(const char *key, double value) {
	char out[96];
	snprintf(out, sizeof out, ",\"%s\":%.10g", key, value == value && value - value == 0 ? value : 0);
	said += out;
}
template <class T> static void list(const char *key, const T *value, int count) {
	said += ",\""; said += key; said += "\":[";
	char out[48];
	for (int i = 0; i < count; i++) { snprintf(out, sizeof out, "%s%.10g", i ? "," : "", (double)value[i]); said += out; }
	said += ']';
}

extern "C" {

void raw_close() {
	delete raw; raw = nullptr;
	delete file; file = nullptr;
	said.clear(); said.shrink_to_fit();
	values.clear(); values.shrink_to_fit();
}


uint16_t *raw_values();

static int unpacked(void *bytes, int size, int filler) {
	raw_close();
	file = new File(bytes, size, filler);
	raw = reader();
	int error = raw->open_datastream(file);
	if (error) return error;
	file->past = false;
	error = raw->unpack();
	return error ? error : raw->error_count() ? LIBRAW_DATA_ERROR : 0;
}
static uint64_t digest() {
	const uint16_t *each = raw_values();
	const size_t count = each ? (size_t)raw->imgdata.sizes.raw_width * raw->imgdata.sizes.raw_height : 0;
	uint64_t sum = 1469598103934665603u;
	for (size_t i = 0; i < count; i++) sum = (sum ^ each[i]) * 1099511628211u;
	return sum;
}

int raw_open(void *bytes, int size) {
	int error = unpacked(bytes, size, -1);
	if (error || !file->past) return error;
	const uint64_t was = digest();
	error = unpacked(bytes, size, 0x5A);
	return error ? error : digest() == was ? 0 : LIBRAW_DATA_ERROR;
}

static bool listed(const char *make, const char *model) {
	for (const char **each = LibRaw::cameraList(); *each; each++) {
		const char *name = *each;
		bool same = true;
		for (const char *part : {make, model}) for (; same && *part; part++) {
			if (*part == ' ') continue;
			while (*name == ' ') name++;
			same = (*name | 32) == (*part | 32);
			if (same) name++;
		}
		if (same && (!*name || !strncmp(name, " (", 2) || !strncmp(name, " /", 2))) return true;
	}
	return false;
}

const char *raw_about() {
	auto &d = raw->imgdata;
	auto &s = d.sizes;
	auto &c = d.color;
	said = "{\"libraw\":1";
	text("make", d.idata.make); text("model", d.idata.model);
	const char *how = raw->unpack_function_name();
	bool sure = true;
	for (const char *each : {"panasonicC8_load_raw()", "olympus_load_raw()", "sony_arw_load_raw()"}) sure = sure && strcmp(how, each);
	number("sure", sure);
	number("listed", listed(d.idata.make, d.idata.model));
	number("rawWidth", s.raw_width); number("rawHeight", s.raw_height); number("width", s.width); number("height", s.height);
	number("left", s.left_margin); number("top", s.top_margin); number("flip", s.flip); number("aspect", s.pixel_aspect);
	number("filters", d.idata.filters); number("colors", d.idata.colors); number("fuji", raw->is_fuji_rotated()); number("plain", d.rawdata.raw_image != nullptr);
	number("dng", d.idata.dng_version);
	number("pictures", d.idata.raw_count);
	int pattern[256];
	for (int y = 0; y < 16; y++) for (int x = 0; x < 16; x++) pattern[y * 16 + x] = d.idata.filters ? raw->COLOR(y, x) : 0;
	list("pattern", pattern, 256);
	number("black", c.black);
	list("cblack", c.cblack, 6 + (c.cblack[4] * c.cblack[5] < 4096 ? c.cblack[4] * c.cblack[5] : 0));
	number("white", c.maximum);
	list("asShot", c.cam_mul, 4);
	list("matrix", &c.cam_xyz[0][0], 12);
	unsigned crop[4] = {s.raw_inset_crops[0].cleft, s.raw_inset_crops[0].ctop, s.raw_inset_crops[0].cwidth, s.raw_inset_crops[0].cheight};
	list("crop", crop, 4);
	number("time", (double)d.other.timestamp); number("iso", d.other.iso_speed); number("exposure", d.other.shutter);
	number("aperture", d.other.aperture); number("focal", d.other.focal_len);
	text("lens", d.lens.Lens); text("artist", d.other.artist);
	said += '}';
	return said.c_str();
}

uint16_t *raw_values() {
	auto &s = raw->imgdata.sizes;
	const uint16_t *from = raw->imgdata.rawdata.raw_image;
	if (!from) return nullptr;
	if (!s.raw_pitch || s.raw_pitch == s.raw_width * 2) return (uint16_t *)from;
	values.resize((size_t)s.raw_width * s.raw_height);
	size_t pitch = s.raw_pitch ? s.raw_pitch / 2 : s.raw_width;
	for (int y = 0; y < s.raw_height; y++) memcpy(&values[(size_t)y * s.raw_width], from + y * pitch, s.raw_width * 2);
	return values.data();
}

int raw_preview() {
	if (raw->unpack_thumb() || raw->imgdata.thumbnail.tformat != LIBRAW_THUMBNAIL_JPEG) return 0;
	return raw->imgdata.thumbnail.tlength;
}
const char *raw_preview_bytes() { return raw->imgdata.thumbnail.thumb; }

}
