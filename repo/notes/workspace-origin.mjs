// SPDX-License-Identifier: AGPL-3.0-only
import {refuse} from './provider-http.mjs';

export function workspaceOrigin(value) {
	if (typeof value !== 'string' || value !== value.trim()) refuse('workspace-address', 'Enter the HTTPS origin of your workspace.');
	const url = URL.parse(value);
	if (!url) refuse('workspace-address', 'Enter the HTTPS origin of your workspace.');
	if (url.protocol !== 'https:' || url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash)
		refuse('workspace-address', 'Enter the HTTPS origin of your workspace.');
	return url.origin;
}
