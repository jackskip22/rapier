// SPDX-License-Identifier: AGPL-3.0-only
export function installNodeTestBaseline(scope = globalThis) {
  if (scope.Intl && typeof scope.Intl.DurationFormat !== 'function') {
    scope.Intl.DurationFormat = class DurationFormat {
      constructor(_locales, options = {}) {
        this.hoursDisplay = options.hoursDisplay || 'auto';
      }
      format(d = {}) {
        const h = Number(d.hours || 0), m = Number(d.minutes || 0), s = Number(d.seconds || 0);
        if (h > 0 || this.hoursDisplay === 'always') {
          return h + ':' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
        }
        return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
      }
    };
  }
}
installNodeTestBaseline();
