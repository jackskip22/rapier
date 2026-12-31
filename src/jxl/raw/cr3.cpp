// SPDX-License-Identifier: AGPL-3.0-only
#include "src/decoders/crx.cpp"

static INT64 rest(const CrxBitstream &code) { return (code.mdatSize + code.curBufSize - code.curPos) * 8 + code.bitsLeft; }
static bool whole(const CrxBitstream &code) { const INT64 left = rest(code); return left >= 0 && left <= 7; }

static bool wholeSteps(const CrxImage *all, const CrxTile &tile) {
	CrxBitstream code;
	code.bitData = 0; code.bitsLeft = 0; code.curPos = 0; code.curBufSize = 0;
	code.mdatSize = tile.mdatQPDataSize; code.curBufOffset = all->mdatOffset + tile.dataOffset; code.input = all->input;
	crxFillBuffer(&code);
	const int wide = (tile.width + 7) >> 3, high = (tile.height + 1) >> 1;
	std::vector<int32_t> lines(2 * (wide + 2));
	int32_t k = 0, *before = lines.data(), *now = before + wide + 2;
	for (int row = 0; row < high; row++) {
		if (row) crxDecodeGolombNormal(&code, wide, before, now, &k); else crxDecodeGolombTop(&code, wide, now, &k);
		std::swap(before, now);
	}
	return whole(code);
}

class Reader : public LibRaw {
protected:
	void crxLoadDecodeLoop(void *data, int planes) override {
		LibRaw::crxLoadDecodeLoop(data, planes);
		const CrxImage *all = (const CrxImage *)data;
		for (int tile = 0; tile < all->tileRows * all->tileCols; tile++) if (all->tiles[tile].hasQPData && !wholeSteps(all, all->tiles[tile])) derror();
		for (int tile = 0; tile < all->tileRows * all->tileCols; tile++) for (int plane = 0; plane < planes; plane++) for (int band = 0; band < all->subbandCount; band++) {
			const CrxSubband &each = all->tiles[tile].comps[plane].subBands[band];
			if (!each.dataSize || !each.bandParam) continue;
			if (!whole(each.bandParam->bitStream)) derror();
		}
	}
};
LibRaw *reader() { return new Reader(); }
