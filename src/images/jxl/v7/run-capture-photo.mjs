// SPDX-License-Identifier: MIT
import {DECODER_SNAPSHOT} from '../decoder-setting.mjs';
import {runCaptureUsing, finished} from './run-capture.mjs';
import {resultFacts} from './result-reference.mjs';
import {capturePhotoRunner} from './capture-photo-runner.mjs';
export {prepareCapturePhoto} from './capture-photo-runner.mjs';
import {CAPTURE_TOOLS_LEAN} from '../capture-codec.mjs';
import {setRegionFrameHook} from '../capture-photo.mjs';
import {qualityLooks} from '../photo-region-search.mjs';
import {regionPhotoFrameSteps, regionLexerFrameBytes} from '../photo-rgb.mjs';
import {seedLexer} from '../visual-lexer-plan.mjs';
import {fileStage} from '../capture-file-stage.mjs';
import {SHARED_PHOTO_SEARCH as search} from '../photo-plane-measured.mjs';
import {runPhotoLadder} from './capture-photo-ladder.mjs';
import {wholePhotoOutputSteps} from './whole-photo.mjs';
import {rebuiltPhotoOutputMeasure} from './rebuilt-photo-output-measure.mjs';
import {MEASURED_EFFORT} from '../effort-level.mjs';
import {measuredLook} from '../photo-quality-table.mjs';
import {stillWholeLowCaptureSteps, prepareStillWholeLow} from './still-whole-low.mjs';


const floorFrame = options => !!options.floorImage;
if ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)) setRegionFrameHook(regionLexerFrameBytes);
const policy = {qualityLooks, lexer: (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_TEACH__ !== 'undefined' && __RAPIER_JXL_TEACH__ === true)) ? seedLexer : null, regionPhotoFrameSteps: (rows, width, height, options) =>
  fileStage('photo-frame', () => regionPhotoFrameSteps(rows, width, height, {...options, photoSearch: search}), bytes => bytes,
    options.photoAdmission, floorFrame(options)), photoSearch: search};
const wholePhoto = (data, width, height, options) =>
  wholePhotoOutputSteps(data, width, height, {...options, maxPixels: width * height}, rebuiltPhotoOutputMeasure);

export function captureRunner(tools = CAPTURE_TOOLS_LEAN, backend = {}) {
  const measuredBackend = {...backend, answerer(coding, pixels, ran) {
    const provided = backend.answerer?.(coding, pixels, ran);
    if ((coding.photoBlockEffort ?? coding.effort ?? 3) < 4) return provided;
    return Promise.resolve(provided).then(answer => {
      const pending = new Set();
      return Object.assign(value => {
        if (value.photoOutput !== true) return answer?.(value) ?? null;
        const promise = Promise.resolve(value.await);
        pending.add(promise);
        promise.then(() => pending.delete(promise), () => pending.delete(promise));
        return promise;
      }, {options: answer?.options, async retire() {
        let failed = false, failure;
        try { await answer?.retire?.(); } catch (error) { failed = true; failure = error; }
        await Promise.allSettled(pending);
        if (failed) throw failure;
      }});
    });
  }};
  const wholeLow = backend.wholeLow ?? stillWholeLowCaptureSteps;
  const prepLow = backend.prepareWholeLow ?? prepareStillWholeLow;
  return capturePhotoRunner(tools, measuredBackend, async ({input, options, hooks, coding, photo, exact}) => {
    const asked = options.effort ?? 3, hasSnap = !!(options.fidelity && DECODER_SNAPSHOT in options.fidelity);
    const ownWholePhoto = hasSnap ? (data, width, height, opts) => wholePhoto(data, width, height, {...opts, [DECODER_SNAPSHOT]: options.fidelity[DECODER_SNAPSHOT]}) : wholePhoto;
    const look = asked >= MEASURED_EFFORT && coding.readingIntent !== undefined ? measuredLook(coding.readingIntent) : undefined;
    const activeLow = backend.enableWholeLow !== false ? wholeLow : null;
    if (activeLow && asked >= 3 && asked < MEASURED_EFFORT && coding.readingIntent !== undefined) await prepLow(hooks.signal);
    const customPolicy = backend.lexer ? {...policy, lexer: backend.lexer} : policy;
    const lowLexer = asked >= 4 && asked < MEASURED_EFFORT ? backend.lexer ?? null : null;
    const onLexerEvaluated = asked >= 4 && asked <= 6 ? id => { if (typeof id === 'string' && id) resultFacts(options, {lexer: id}); } : undefined;
    coding = {...coding, photoSearch: search, wholePhoto: ownWholePhoto, ...(activeLow && {wholeLow: activeLow}),
      ...(lowLexer && {lexer: lowLexer}), ...(onLexerEvaluated && {onLexerEvaluated}), ...(look !== undefined && {readingLook: look})};
    if (asked < MEASURED_EFFORT)
      return runCaptureUsing(input, options, hooks, coding, photo);
    return runPhotoLadder({policy: customPolicy, input, options, hooks, coding, photo, exact,
      runCaptureUsing, finished});
  });
}
