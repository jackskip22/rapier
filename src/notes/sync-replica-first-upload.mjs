// SPDX-License-Identifier: AGPL-3.0-only
export async function observeMoveSource(state, from, remote, get, direct) {
	const listed = remote.get(from), op = state.pending[from];
	if (!direct || state.base[from] || !op?.ifAbsent || op.atomic) return {source: listed};
	const seen = listed ?? await get(from);
	return {source: op.attempted && seen?.hash === op.hash ? seen : null, upload: op.id};
}

export function finishDirectMove(next, move, upload) {
	next.moves = next.moves.filter(row => row.from !== move.from || row.to !== move.to);
	delete next.base[move.from];
	if (upload && next.pending[move.from]?.id === upload) delete next.pending[move.from];
}
