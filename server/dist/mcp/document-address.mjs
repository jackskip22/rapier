// SPDX-License-Identifier: AGPL-3.0-only
export const UNIQUE_ADDRESS = /^u[a-f0-9]{64}$/;
export const DOCUMENT_ADDRESS = /^u?[a-f0-9]{64}$/;
export const documentObject = (env, address) => env.DOCUMENTS.get(UNIQUE_ADDRESS.test(address)
  ? env.DOCUMENTS.idFromString(address.slice(1)) : env.DOCUMENTS.idFromName(address));
