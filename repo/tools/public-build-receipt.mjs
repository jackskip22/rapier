// SPDX-License-Identifier: AGPL-3.0-only
export function publicBuildReceipt(receipt) {
  const profiles = Object.fromEntries(Object.entries(receipt.profiles).map(([name, profile]) => {
    const {reuse, ...identity} = profile;
    return [name, identity];
  }));
  return {...receipt, profiles};
}
