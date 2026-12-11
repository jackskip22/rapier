// SPDX-License-Identifier: MIT
import {lowWholeCaptureSteps} from './capture-photo-runner.mjs';
import {timedSteps} from '../stage-trace.mjs';
import {shrinkSharedKernels} from '../kernel-runtime.mjs';
import {dropTransientPools} from '../call-scope.mjs';
import {part} from '../bits.mjs';
import {measuredLook, LAND_KEEP, TILE_SIDE, settlesOnCoefficients} from '../photo-quality-table.mjs';
import {usesCoeffLookLanding} from './native-still-prediction.mjs';
import {ordinaryStillReader, predictedFacts} from './ordinary-still-policy.mjs';
import {windowsReady} from './ordinary-still-window.mjs';
import {settledFacts} from './low-intent-quality.mjs';
import {lowPhotoSteps, lowPhotoRoute, smoothPhoto} from './low-photo.mjs';
import {letteredSteps, lettersRead} from './page-route.mjs';
import {textFloorEligible, textFloorSteps} from '../text-floor.mjs';
import {smallPicture, subSixScale, singleGroup, smallPictures, smallLanding, smoothTileLayout, chromaDzMode} from '../photo-v6-settings.mjs';
import {wholePhotoTarget} from '../photo-whole-policy.mjs';
import {inspectPixels} from '../lossless.mjs';
import {planGate, lowPlanPictureSteps} from '../photo-whole-search.mjs';
import {prepareV6} from '../photo-v6-planes.mjs';
import {stillPhotoProvider} from '../photo-v6-provider.mjs';
import {plainLayout} from '../photo-plane-levels.mjs';
import {fixedStrategyImage} from '../varblock-core.mjs';
import {writeImageSteps} from '../photo-image-write.mjs';
import {lookMetadata, lowLexer} from '../look-table.mjs';
import {over} from '../photo-look.mjs';
import {bespokeLookMeasure} from '../photo-look-bespoke.mjs';
import {cpuMeasure} from '../photo-measure.mjs';
import {rebuildShown} from '../photo-rebuild.mjs';
import {seedLexer, lexerQuantOn} from '../visual-lexer-plan.mjs';
import {journaled, journaling, stage} from '../step-journal.mjs';
import {fail} from './primitives.mjs';
import {STILL_MEASURED_EFFORT} from '../effort-level.mjs';

export const LOW_MEASURED_PIXELS = 400000;
const lowDesigns = quality => quality >= 90 ? ['standard:0', 'dcBuckets:wanted'] : ['standard:0'];
const opaque = data => { for (let at = 3; at < data.length; at += 4) if (data[at] !== 255) return false; return true; };

export const createStillWholeLowReader = options => ordinaryStillReader({...options, measuringEffort: STILL_MEASURED_EFFORT});
export const stillWholeLowPredictedFacts = codec => predictedFacts(codec);
export const prepareStillWholeLow = signal => windowsReady(signal);

export function stillWholeLowLexer(effort, makeLexer = (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_TEACH__ !== 'undefined' && __RAPIER_JXL_TEACH__ === true)) ? seedLexer : null, onLexerEvaluated) {
  if (!(effort >= 4 && effort <= 6) || !makeLexer) return null;
  const base = typeof makeLexer === 'function' ? makeLexer() : makeLexer;
  if (!base || !onLexerEvaluated) return base;
  return {...base,
    ...(base.lfGroup && {lfGroup: (rgba, w, h, intent, cb = onLexerEvaluated) => base.lfGroup(rgba, w, h, intent, cb)}),
    ...(base.plan && {plan: (rgba, w, h, q, intent, asked = effort, cb = onLexerEvaluated) => base.plan(rgba, w, h, q, intent, asked, cb)}),
  };
}

function lowRouteSteps(data, width, height, options, route, lexer = null) {
  return route ? lowPhotoSteps(data, width, height, {...options, colorSpace: 'srgb'}, route, lexer) : null;
}

export const stillWholeLowTargetSteps = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true && !(typeof __RAPIER_JXL_TEACH__ !== 'undefined' && __RAPIER_JXL_TEACH__ === true)) ? null : function stillWholeLowTargetSteps(data, width, height, settings, {intent, signal, selected, lexer, onLexerEvaluated, fit} = {}) {
  const singleSmall = smallLanding(width, height, settings.effort);
  if (settlesOnCoefficients(settings.effort) && (settings.effort === 4 && !singleSmall || width * height > LOW_MEASURED_PIXELS) && usesCoeffLookLanding(intent)) return null;
  if (lexer?.seed && width * height > LOW_MEASURED_PIXELS) return null;
  if (Math.max(width, height) > TILE_SIDE) return null;
  const isSmoothSmall = singleSmall && smoothPhoto(data, width, height);
  if ((settings.colorSpace ?? 'srgb') !== 'srgb' || (singleSmall ? settings.quality >= 100 : settings.quality >= 95) ||
    (singleSmall ? !isSmoothSmall && subSixScale(width, height) : smallPicture(width, height)) || !opaque(data) ||
    (!isSmoothSmall && (inspectPixels(data, width, height).palette || textFloorEligible(data, width, height, settings)))) return null;
  const lowSettings = settings.lowIntent !== undefined ? settings : {...settings, lowIntent: intent};
  const route = lowPhotoRoute(data, width, height, lowSettings, settledFacts.get(data));
  if (!route) return null;
  let {plan} = isSmoothSmall || !lexer ? {plan: null} : planGate(lexer, data, width, height, lowSettings.quality, intent, lowSettings.effort, onLexerEvaluated);
  if (!fit && intent >= 0.75 && (isSmoothSmall || (singleSmall && !plan)))
    plan = {layout: smoothTileLayout(width, height), smoothTile: isSmoothSmall, options: {compactDct8: true, tableBands: 6, dct8Bands: 8}};
  if (width * height > 2097152) { dropTransientPools(); shrinkSharedKernels(); }
  const ownLexer = lowLexer() && (lowSettings.effort === 4 || lowSettings.effort === 5) ? lexer : null;
  return plan ? timedSteps('low-plan-route', lowMeasuredSteps(data, width, height, lowSettings, {signal, selected, intent, route, lexer: ownLexer}, plan)) : null;
}

function lowShownMeasure(data, width, height) {
  const measure = cpuMeasure(data, width, height, {
    native: true,
    immutable: true,
    cacheBytes: 0,
    rgbaOutputs: image => {
      const shown = rebuildShown(image);
      return [{kind: 'package', rgba: shown.rgba}, {kind: 'native', rgba: shown.native()}];
    },
  });
  return {measure: (image, want) => measure(image, want), destroy: () => measure.destroy()};
}

function* lowMeasuredSteps(data, width, height, settings, {signal, selected, intent, route, lexer = null}, plan) {
  const emitSelected = (bytes, look) => {
    if (bytes)
      selected?.({kept: 'lossy', measurements: Number.isFinite(look) ? [{...lookMetadata(), score: look, domain: 'encoder-reconstruction'}] : []});
    return bytes;
  };
  if (smallPictures() && singleGroup(width, height) && journaling()) {
    const out = yield* stage('low-small', function* () {
      let look = NaN;
      const bytes = yield* runLowMeasuredSteps(data, width, height, settings, {signal, intent, route, lexer}, plan, (b, l) => { look = l; return b; });
      return {bytes, look};
    }, undefined, true);
    return emitSelected(out.bytes, out.look);
  }
  return yield* runLowMeasuredSteps(data, width, height, settings, {signal, intent, route, lexer}, plan, emitSelected);
}

function* runLowMeasuredSteps(data, width, height, settings, {signal, intent, route, lexer = null}, plan, answer) {
  const isSmallSingle = smallPictures() && singleGroup(width, height), smoothTiny = !!(plan.smoothTile && Math.min(width, height) <= 64);
  let plainImage = null;
  let own = smoothTiny ? null : yield* part(lowRouteSteps(data, width, height, {...settings, observe: image => { plainImage = image; }}, route, lexer), 0, 3);
  if (!smoothTiny && !own) throw fail('JXL_INTERNAL', 'still-photo-target:low-own');
  if (!smoothTiny && !plainImage) return answer(own);
  const ownOr = function* () { return own ?? (yield* part(lowRouteSteps(data, width, height, settings, route, lexer), 0, 3)); };
  const meter = (typeof __RAPIER_JXL_S2_LOOK__ !== 'undefined' && __RAPIER_JXL_S2_LOOK__ === true) ? lowShownMeasure(data, width, height) : bespokeLookMeasure(data, width, height, signal), want = {ssimulacra2: true, butteraugli: false};
  const keep = over('rebuild', LAND_KEEP);
  try {
    const score = function* (image, minScore) {
      const v = meter.measure(image, minScore === undefined ? want : {...want, minScore});
      return (typeof v?.next === 'function' ? yield* v : v).ssimulacra2;
    };
    const fastLow = lexerQuantOn();
    if (fastLow && intent !== undefined && own) {
      plainImage = null;
      const T = measuredLook(intent), bar = T + keep;
      const made = yield* part(lowPlanSteps(data, width, height, settings, {signal}, plan), 1, 3);
      try {
        const planLook = yield* score(made.image);
        if (planLook < bar) {
          if (planLook >= bar - over('rebuild', 0.35)) {
            const slope = over('slope', Math.max(0.5, 0.9 + 0.02 * (settings.quality - 70)));
            const upperQ = Math.min(99.3, Math.round((settings.quality + (bar + over('rebuild', 0.12) - planLook) / slope) * 100) / 100);
            if (upperQ > settings.quality + 0.04) {
              const lifted = yield* lowPlanSteps(data, width, height, {...settings, quality: upperQ}, {signal}, plan);
              try {
                const liftedLook = yield* score(lifted.image, bar);
                if (liftedLook >= bar) {
                  const smaller = yield* lifted.write();
                  if (smaller && smaller.length < own.length) return answer(smaller, liftedLook);
                }
              } finally { lifted.release(); }
            }
          }
          return answer(own);
        }
        if (planLook > T + over('rebuild', 0.6)) {
          const slope = over('slope', Math.max(0.5, 0.9 + 0.02 * (settings.quality - 70))), lowerQ = Math.round((settings.quality - (planLook - (T + over('rebuild', 0.3))) / slope) * 100) / 100;
          const again = yield* lowPlanSteps(data, width, height, {...settings, quality: lowerQ}, {signal}, plan);
          try {
            const lowerLook = yield* score(again.image);
            if (lowerLook >= bar) {
              const smaller = yield* again.write();
              if (smaller && smaller.length < own.length) return answer(smaller, lowerLook);
            }
          } finally { again.release(); }
        }
        const photo = yield* made.write();
        if (photo && photo.length < own.length) return answer(photo, planLook);
        return answer(own);
      } finally { made.release(); }
    }
    let ownLook = smoothTiny ? NaN : yield* score(plainImage), raisedQ = NaN;
    plainImage = null;
    if (intent !== undefined && !isSmallSingle && !smoothTiny) {
      const T = measuredLook(intent);
      let q = settings.quality, look = ownLook, prevQ = NaN, prevLook = NaN;
      for (let up = 0; up < 3 && look < T + keep && q < 99.2; up++) {
        const defSlope = over('slope', Math.max(0.5, 0.9 + 0.02 * (q - 70)));
        const slope = Number.isFinite(prevQ) && q - prevQ > 0.15 ? Math.max(0.2, Math.min(2.5, (look - prevLook) / (q - prevQ))) : defSlope;
        const nextQ = Math.min(99.3, Math.round((q + Math.max(0.5, (T + keep + 0.25 - look) / slope)) * 100) / 100);
        let image = null;
        const bytes = yield* part(lowRouteSteps(data, width, height, {...settings, quality: nextQ, observe: i => { image = i; }}, route, lexer), 0, 3);
        if (!bytes || !image) break;
        const next = yield* score(image); image = null;
        prevQ = q; prevLook = look; q = nextQ; look = next;
        own = bytes; ownLook = next; raisedQ = q;
      }
      let lo = [prevQ, prevLook], hi = [q, look];
      for (let back = 0; back < 2 && Number.isFinite(lo[0]) && lo[1] < T + keep && hi[1] > T + keep + 0.6; back++) {
        const backQ = Math.round((lo[0] + (T + keep + 0.25 - lo[1]) * (hi[0] - lo[0]) / (hi[1] - lo[1])) * 100) / 100;
        if (!(backQ > lo[0] + 0.05 && backQ < hi[0] - 0.05)) break;
        let image = null;
        const bytes = yield* part(lowRouteSteps(data, width, height, {...settings, quality: backQ, observe: i => { image = i; }}, route, lexer), 0, 3);
        if (!bytes || !image) break;
        const reading = yield* score(image); image = null;
        if (reading >= T + keep) { hi = [backQ, reading]; if (bytes.length < own.length) { own = bytes; ownLook = reading; raisedQ = backQ; } }
        else lo = [backQ, reading];
      }
    }
    const minPlanQ = 8;
    const targetLook = intent !== undefined ? (isSmallSingle && smallPicture(width, height) ? wholePhotoTarget(0, intent, false, true, Math.min(width, height) < 57) : measuredLook(intent)) : NaN;
    const bar = smoothTiny ? targetLook + keep : intent !== undefined ? Math.min(ownLook, targetLook + keep) : ownLook;
    let startQ = Math.max(minPlanQ, settings.quality);
    const rose = Number.isFinite(raisedQ);
    let made = yield* part(lowPlanSteps(data, width, height, {...settings, quality: startQ}, {signal}, plan), 1, 3);
    try {
      let planLook = yield* score(made.image, isSmallSingle || rose ? undefined : bar);
      for (let up = 0; (isSmallSingle || rose) && up < 2 && planLook < bar && startQ < 99.2; up++) {
        const sharedPrep = made.prepared;
        made.release();
        startQ = Math.min(99.3, Math.round((startQ + Math.max(2.0, (bar + 0.25 - planLook) / 0.45)) * 100) / 100);
        made = yield* lowPlanSteps(data, width, height, {...settings, quality: startQ}, {signal}, plan, sharedPrep);
        planLook = yield* score(made.image);
      }
      if (planLook < bar) return answer(yield* ownOr(), ownLook);
      let photo = null, kept = planLook;
      photo = yield* made.write();
      if (photo && intent !== undefined) {
        const T = targetLook;
        let curQ = startQ, curLook = planLook, prevQ = NaN, prevLook = NaN, under = null;
        for (let step = 0; step < (isSmallSingle || rose ? 4 : 1) && curLook > T + over('rebuild', 0.6); step++) {
          const defSlope = over('slope', Math.max(0.5, 0.9 + 0.02 * (curQ - 70)));
          const slope = (isSmallSingle || rose) && Number.isFinite(prevQ) && prevQ - curQ > 0.15 ? Math.max(0.08, Math.min(2.5, (prevLook - curLook) / (prevQ - curQ))) : defSlope;
          const lowerQ = under ? Math.round((under[0] + (T + keep + 0.25 - under[1]) * (curQ - under[0]) / (curLook - under[1])) * 100) / 100
            : Math.max(minPlanQ, Math.round((curQ - (curLook - (T + over('rebuild', 0.3))) / slope) * 100) / 100);
          if (under && !(lowerQ > under[0] + 0.05)) break;
          if (!(lowerQ < curQ - 0.05)) break;
          const again = yield* lowPlanSteps(data, width, height, {...settings, quality: lowerQ}, {signal}, plan, isSmallSingle ? made.prepared : null);
          try {
            const lowerLook = yield* score(again.image);
            if (!(lowerLook >= T + keep)) { if (!rose) break; under = [lowerQ, lowerLook]; continue; }
            const smaller = yield* again.write();
            if (smaller && (!photo || smaller.length < photo.length)) { photo = smaller; kept = lowerLook; }
            prevQ = curQ; prevLook = curLook; curQ = lowerQ; curLook = lowerLook;
          } finally { again.release(); }
        }
      }
      if (photo && (!own || photo.length < own.length)) return answer(photo, kept);
      return answer(yield* ownOr(), ownLook);
    } finally { made.release(); }
  } finally { meter.destroy?.(); }
}

function* lowPlanSteps(data, width, height, settings, {signal}, plan, sharedPrepared = null) {
  const useUpload = !(smallPictures() && subSixScale(width, height));
  const quality = settings.quality, prepared = sharedPrepared ?? prepareV6(data, width, height, {}, {}, {banded: true, upload: useUpload, effort: settings.effort});
  const writeEffort = smallPictures() && singleGroup(width, height) ? Math.max(settings.effort, 5) : settings.effort;
  if (plan.smoothTile) {
    const provider = stillPhotoProvider(prepared), base = provider.base(quality, {keepPlanes: true, filter: 'plain'});
    const image = fixedStrategyImage(base, width, height, {...provider.blockOptions(base), ...(plan.options ?? {}), layout: plan.layout}).image;
    signal?.throwIfAborted();
    yield 0.5;
    return {image, prepared, release: () => {}, write: () => timedSteps('entropy-write', part(writeImageSteps(image, writeEffort, undefined, lowDesigns(quality)), 1, 2))};
  }
  const banded = yield* lowPlanPictureSteps(prepared, plan, quality, signal);
  let image;
  if (banded) image = banded.image;
  else {
    const provider = stillPhotoProvider(prepared), {field, sharpness, transforms, epfScale = 1.0} = plan;
    let base = provider.base(quality, {keepPlanes: true, ...(field && {fieldScale: field}), ...(sharpness && {sharpness})});
    if (epfScale !== 1.0 && base.epf) base = {...base, epf: base.epf * epfScale};
    const options = {...(plan.providerBlocks || !plan.options ? provider.blockOptions(base) : {}), ...(plan.options ?? {}), ...(quality > 85 && {gentleChromaDz: chromaDzMode()}), ...(transforms && {transforms})};
    image = fixedStrategyImage(base, width, height, {...options, layout: plainLayout(base)}).image;
  }
  signal?.throwIfAborted();
  yield 0.5;
  return {image, prepared, release: () => banded?.release(), write: () => timedSteps('entropy-write', part(writeImageSteps(image, writeEffort, undefined, lowDesigns(quality)), 1, 2))};
}

export const stillWholeLowRoute = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : async function stillWholeLowRoute(picture, settings, {intent, target, read, lossy, hooks, selected, exact}) {
  const {data, width, height} = picture;
  const lettered = read && await lettersRead(hooks.journal, picture, settings) ? letteredSteps(picture, settings, intent, exact, selected) : null;
  const route = !lettered && !target ? await journaled(hooks.journal, 'low-route', () => lowPhotoRoute(data, width, height, settings, settledFacts.get(data))) : null;
  const floored = lossy && !target && await journaled(hooks.journal, 'text-floor', () => textFloorEligible(data, width, height, settings, settledFacts.get(data)));
  const low = lettered ? null : target ?? lowRouteSteps(data, width, height, settings, route, lowLexer() && (settings.effort === 4 || settings.effort === 5) ? hooks.lexer : null);
  const measuredFast = !(typeof __RAPIER_JXL_RAPIER__ !== 'undefined' && __RAPIER_JXL_RAPIER__ === true) &&
    !lettered && !target && !!route && settings.effort === STILL_MEASURED_EFFORT &&
    Number.isFinite(settings.measuredScore) && settings.measuredScore >= settings.measuredFloor;
  return {
    lettered,
    low,
    wrap: coded => {
      if (!measuredFast) return floored ? textFloorSteps(coded, data, width, height, settings.colorSpace) : coded;
      return (function* () {
        let lossy = null;
        const run = (function* () { return lossy = yield* coded; })();
        const bytes = yield* (floored ? textFloorSteps(run, data, width, height, settings.colorSpace) : run);
        if (bytes && bytes === lossy)
          selected?.({kept: 'lossy', measurements: [{...lookMetadata(), score: settings.measuredScore, floor: settings.measuredFloor, domain: 'encoder-reconstruction'}]});
        return bytes;
      })();
    },
  };
}

export function* stillWholeLowCaptureSteps(data, width, height, {effort, readingIntent, signal, facts, lexer, onLexerEvaluated, exactSteps, capQuality}) {
  const activeLexer = lexer ? stillWholeLowLexer(effort, lexer, onLexerEvaluated) : null;
  const targetSteps = activeLexer && stillWholeLowTargetSteps ? (settings, selected) => stillWholeLowTargetSteps(data, width, height, settings, {
    intent: readingIntent,
    signal,
    selected,
    lexer: activeLexer,
    onLexerEvaluated,
  }) : null;
  return yield* lowWholeCaptureSteps(data, width, height, {effort, readingIntent, signal, facts, exactSteps, capQuality, targetSteps, lexer: activeLexer});
}
