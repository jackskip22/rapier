// SPDX-License-Identifier: AGPL-3.0-only
// The one call into OpenJPEG: a JP2 file or a bare J2K stream to straight RGBA samples of 8 or 16 bits, with its color profile.
// Answers eight 32-bit words: status (0 read, 1 damaged, 2 not read, 3 too large), width, height, bits, gray, samples, profile, its length.
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "openjpeg.h"

typedef struct { const uint8_t *data; size_t length, at; } Source;
static OPJ_SIZE_T take(void *to, OPJ_SIZE_T n, void *user) {
	Source *s = user;
	if (s->at >= s->length) return (OPJ_SIZE_T)-1;
	if (n > s->length - s->at) n = s->length - s->at;
	memcpy(to, s->data + s->at, n);
	s->at += n;
	return n;
}
static OPJ_OFF_T skip(OPJ_OFF_T n, void *user) {
	Source *s = user;
	if (n < 0 || (size_t)n > s->length - s->at) return -1;
	s->at += n;
	return n;
}
static OPJ_BOOL seek(OPJ_OFF_T n, void *user) {
	Source *s = user;
	if (n < 0 || (size_t)n > s->length) return OPJ_FALSE;
	s->at = n;
	return OPJ_TRUE;
}
static void count(const char *message, void *user) { (void)message; ++*(int *)user; }

// The sample of component `c` under picture point x, y, unsigned.
static int at(const opj_image_t *image, int c, uint32_t x, uint32_t y) {
	const opj_image_comp_t *k = &image->comps[c];
	uint32_t i = (image->x0 + x) / k->dx, j = (image->y0 + y) / k->dy, i0 = (image->x0 + k->dx - 1) / k->dx, j0 = (image->y0 + k->dy - 1) / k->dy;
	i = i > i0 ? i - i0 : 0;
	j = j > j0 ? j - j0 : 0;
	if (i >= k->w) i = k->w - 1;
	if (j >= k->h) j = k->h - 1;
	return k->data[(size_t)j * k->w + i] + (k->sgnd ? 1 << (k->prec - 1) : 0);
}
static int within(int v, int top) { return v < 0 ? 0 : v > top ? top : v; }

int32_t *decode(const uint8_t *data, size_t length, uint32_t limit) {
	int32_t *out = calloc(8, 4);
	if (!out) return 0;
	out[0] = 1;
	Source source = {data, length, 0};
	int jp2 = length > 12 && !memcmp(data + 4, "jP  ", 4), errors = 0;
	opj_codec_t *codec = opj_create_decompress(jp2 ? OPJ_CODEC_JP2 : OPJ_CODEC_J2K);
	opj_stream_t *stream = opj_stream_default_create(OPJ_TRUE);
	opj_image_t *image = 0;
	opj_dparameters_t parameters;
	opj_set_default_decoder_parameters(&parameters);
	opj_set_error_handler(codec, count, &errors);
	opj_stream_set_user_data(stream, &source, 0);
	opj_stream_set_user_data_length(stream, length);
	opj_stream_set_read_function(stream, take);
	opj_stream_set_skip_function(stream, skip);
	opj_stream_set_seek_function(stream, seek);
	// Strict: a stream cut short fails instead of giving what came.
	if (!opj_setup_decoder(codec, &parameters) || !opj_decoder_set_strict_mode(codec, OPJ_TRUE) || !opj_read_header(stream, codec, &image)) goto done;
	uint32_t width = image->x1 - image->x0, height = image->y1 - image->y0;
	if (!width || !height) goto done;
	if ((uint64_t)width * height > limit) { out[0] = 3; goto done; }
	if (!opj_decode(codec, stream, image) || !opj_end_decompress(codec, stream)) goto done;
	int n = image->numcomps, deep = 0;
	out[0] = 2;
	if (n < 1 || n > 4 || image->color_space == OPJ_CLRSPC_CMYK || image->color_space == OPJ_CLRSPC_EYCC) goto done;
	// CIELab, a space the file names that is none of these, and alpha multiplied in are not read.
	if (image->icc_profile_buf && !image->icc_profile_len) goto done;
	if (jp2 && !image->icc_profile_len && image->color_space == OPJ_CLRSPC_UNKNOWN) goto done;
	if (image->comps[n - 1].alpha == 2) goto done;
	for (int c = 0; c < n; c++) {
		if (!image->comps[c].data || !image->comps[c].w || !image->comps[c].h) { out[0] = 1; goto done; }
		if (image->comps[c].prec > 16) goto done;
		if (image->comps[c].prec > 8) deep = 1;
	}
	int gray = n < 3, full = deep ? 65535 : 255;
	// Luma and chroma where the file says so, or where only the second and third channels are smaller.
	int ycc = !gray && (image->color_space == OPJ_CLRSPC_SYCC || (image->color_space != OPJ_CLRSPC_SRGB && image->comps[0].dx == 1 && image->comps[1].dx != 1));
	if (ycc && (image->comps[0].prec != image->comps[1].prec || image->comps[0].prec != image->comps[2].prec)) goto done;
	size_t pixels = (size_t)width * height;
	void *samples = malloc(pixels * 4 * (deep ? 2 : 1));
	if (!samples) { out[0] = 3; goto done; }
	for (uint32_t y = 0; y < height; y++) for (uint32_t x = 0; x < width; x++) {
		int v[4], top[4], rgba[4];
		for (int c = 0; c < n; c++) { v[c] = at(image, c, x, y); top[c] = (1 << image->comps[c].prec) - 1; v[c] = within(v[c], top[c]); }
		if (ycc) {
			int half = 1 << (image->comps[0].prec - 1), cb = v[1] - half, cr = v[2] - half, luma = v[0];
			v[0] = within(luma + (int)(1.402 * (float)cr), top[0]);
			v[1] = within(luma - (int)(0.344 * (float)cb + 0.714 * (float)cr), top[0]);
			v[2] = within(luma + (int)(1.772 * (float)cb), top[0]);
		}
		for (int c = 0; c < n; c++) v[c] = (int)(((int64_t)v[c] * full * 2 + top[c]) / (2 * (int64_t)top[c]));
		rgba[0] = v[0];
		rgba[1] = gray ? v[0] : v[1];
		rgba[2] = gray ? v[0] : v[2];
		rgba[3] = n == 2 || n == 4 ? v[n - 1] : full;
		size_t o = ((size_t)y * width + x) * 4;
		for (int c = 0; c < 4; c++) if (deep) ((uint16_t *)samples)[o + c] = rgba[c]; else ((uint8_t *)samples)[o + c] = rgba[c];
	}
	out[0] = 0;
	out[1] = width;
	out[2] = height;
	out[3] = deep ? 16 : 8;
	out[4] = gray;
	out[5] = (int32_t)(uintptr_t)samples;
	if (image->icc_profile_len && image->icc_profile_buf) {
		void *profile = malloc(image->icc_profile_len);
		if (profile) memcpy(profile, image->icc_profile_buf, image->icc_profile_len);
		out[6] = (int32_t)(uintptr_t)profile;
		out[7] = profile ? image->icc_profile_len : 0;
		if (!profile) out[0] = 3;
	}
done:
	if (image) opj_image_destroy(image);
	opj_stream_destroy(stream);
	opj_destroy_codec(codec);
	return out;
}
